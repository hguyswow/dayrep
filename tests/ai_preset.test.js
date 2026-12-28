const assert = require("assert");
const carryover = require("../src/js/carryover");

// 1. preset 해석 및 기존 엔진 문자열 하위호환
{
  const settings = {
    ai: {
      engine: "hermes",
      endpoints: {
        openrouter: { baseUrl: "https://openrouter.ai/api/v1", model: "default-or-model" },
        opencode: { baseUrl: "https://opencode.ai/zen/go/v1", model: "default-oc-model" }
      },
      presets: [
        { id: "p_risk1", name: "위험성평가 무료", engine: "openrouter", model: "meta-llama/llama-3.3-70b-instruct:free" },
        { id: "p_vis1", name: "사진인식 비전", engine: "gemini", model: "gemini-2.5-flash" }
      ],
      featureEngines: {
        risk: "preset:p_risk1",
        vision: "preset:p_vis1",
        edu: "opencode"
      }
    }
  };

  const rRisk = carryover.resolveAiEngine(settings, "risk");
  assert.strictEqual(rRisk.engine, "openrouter");
  assert.strictEqual(rRisk.model, "meta-llama/llama-3.3-70b-instruct:free");
  assert.strictEqual(rRisk.baseUrl, "https://openrouter.ai/api/v1");
  assert.strictEqual(rRisk.presetName, "위험성평가 무료");
  assert.strictEqual(rRisk.isOverride, true);

  const rVis = carryover.resolveAiEngine(settings, "vision");
  assert.strictEqual(rVis.engine, "gemini");
  assert.strictEqual(rVis.model, "gemini-2.5-flash");
  assert.strictEqual(rVis.presetName, "사진인식 비전");

  const rEdu = carryover.resolveAiEngine(settings, "edu");
  assert.strictEqual(rEdu.engine, "opencode");
  assert.strictEqual(rEdu.model, "default-oc-model");
  assert.strictEqual(rEdu.presetName, "");
  assert.strictEqual(rEdu.isOverride, true);

  const rBatch = carryover.resolveAiEngine(settings, "batch");
  assert.strictEqual(rBatch.engine, "hermes");
  assert.strictEqual(rBatch.isOverride, false);
}

// 2. 삭제된 프리셋 폴백 (크래시 없이 기본 엔진)
{
  const settings = {
    ai: {
      engine: "hermes",
      presets: [],
      featureEngines: {
        risk: "preset:p_deleted_999"
      }
    }
  };
  const r = carryover.resolveAiEngine(settings, "risk");
  assert.strictEqual(r.engine, "hermes");
  assert.strictEqual(r.isOverride, false);
  assert.strictEqual(r.presetName, "");
}

// 3. vision 폴백 체인: vision 미지정 -> periodic_ai -> 기본 엔진
{
  const s1 = {
    ai: {
      engine: "hermes",
      presets: [{ id: "p_per", name: "주기별", engine: "openrouter", model: "qwen/qwen2.5-vl-72b" }],
      featureEngines: { periodic_ai: "preset:p_per" }
    }
  };
  const rv1 = carryover.resolveAiEngine(s1, "vision");
  assert.strictEqual(rv1.engine, "openrouter");
  assert.strictEqual(rv1.model, "qwen/qwen2.5-vl-72b");

  const s2 = {
    ai: {
      engine: "gemini",
      presets: [{ id: "p_v", name: "전용비전", engine: "opencode", model: "kimi-k2.5" }],
      featureEngines: { periodic_ai: "openrouter", vision: "preset:p_v" }
    }
  };
  const rv2 = carryover.resolveAiEngine(s2, "vision");
  assert.strictEqual(rv2.engine, "opencode");
  assert.strictEqual(rv2.model, "kimi-k2.5");
}

// 4. 정규화: 30개 제한, 잘못된 항목 버림, 길이 자르기, 중복 id 제거
{
  const rawPresets = [];
  for (let i = 0; i < 35; i++) {
    rawPresets.push({ id: "p_" + i, name: "프리셋" + i, engine: "openrouter", model: "m" + i });
  }
  rawPresets.unshift(
    { id: "", name: "빈ID", engine: "openrouter", model: "m" },
    { id: "p_bad_eng", name: "나쁜엔진", engine: "unknown_ai", model: "m" },
    { id: "p_empty_name", name: "   ", engine: "openrouter", model: "m" },
    { id: "p_0", name: "중복ID", engine: "gemini", model: "g" }
  );
  const norm = carryover.createDefaultSettings({ ai: { presets: rawPresets } });
  assert.strictEqual(norm.ai.presets.length, 30);
  assert.strictEqual(norm.ai.presets[0].id, "p_0");
  assert.strictEqual(norm.ai.presets[0].name, "중복ID");
}

console.log("ai_preset.test.js: all tests passed");
