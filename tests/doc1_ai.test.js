const assert = require("assert");

// 최소 브라우저 DOM 스텁
function makeNode(tag) {
  const listeners = {};
  const attrs = {};
  const children = [];
  const classSet = new Set();
  const node = {
    tagName: String(tag || "DIV").toUpperCase(),
    children,
    style: {},
    dataset: {},
    value: "",
    checked: false,
    disabled: false,
    title: "",
    type: "",
    placeholder: "",
    rows: 0,
    colSpan: 1,
    rowSpan: 1,
    _text: "",
    get textContent() {
      return this._text + this.children.map((c) => (c && c.textContent) || "").join("");
    },
    set textContent(v) { this._text = String(v || ""); },
    get innerHTML() { return ""; },
    set innerHTML(_) { children.length = 0; },
    className: "",
    classList: {
      add: (c) => classSet.add(c),
      remove: (c) => classSet.delete(c),
      contains: (c) => classSet.has(c)
    },
    setAttribute: (k, v) => { attrs[k] = String(v); },
    getAttribute: (k) => attrs[k],
    appendChild: (ch) => { if (ch) children.push(ch); return ch; },
    addEventListener: (ev, fn) => {
      if (!listeners[ev]) listeners[ev] = [];
      listeners[ev].push(fn);
    },
    click: () => {
      (listeners.click || []).forEach((fn) => fn({ stopPropagation() {}, preventDefault() {} }));
    },
    scrollIntoView: () => {}
  };
  return node;
}

global.window = global;
global.document = {
  createElement: (tag) => makeNode(tag),
  createTextNode: (txt) => ({ nodeType: 3, textContent: String(txt || "") }),
  activeElement: null
};
global.getComputedStyle = () => ({ fontSize: "12px", lineHeight: "16px" });

window.DayrepCarryover = require("../src/js/carryover.js");
window.DayrepAiPrompts = require("../src/js/ai_prompts.js");
window.DayrepHeadcount = require("../src/js/headcount.js");
require("../src/js/doc1.js");

function findButtons(node, out = []) {
  if (!node) return out;
  if (node.tagName === "BUTTON") out.push(node);
  if (Array.isArray(node.children)) {
    node.children.forEach((ch) => findButtons(ch, out));
  }
  return out;
}

(async () => {
  const invokeCalls = [];
  const toasts = [];
  const container = makeNode("div");
  const settings = window.DayrepCarryover.createDefaultSettings({
    ai: {
      engine: "hermes",
      hermesEndpoint: "http://127.0.0.1:8642/v1/chat/completions",
      featureEngines: { edu: "hermes" },
      endpoints: {
        hermes: { endpoint: "http://127.0.0.1:8642/v1/chat/completions", baseUrl: "", model: "hermes-test" }
      }
    }
  });

  const dayData = {
    date: "2026-12-11",
    eduLog: {
      workType: "철근작업",
      contents: "",
      categories: [{ name: "신규채용", male: 1, female: 0 }],
      participants: [],
      methods: [],
      instructor: { name: "홍길동", rank: "과장", time: "07:00" },
      place: "현장",
      note: ""
    },
    tbmLog: { workSection: "1공구" },
    patrol: { weather: "맑음" },
    siteContext: {}
  };

  const ctx = {
    dayData,
    settings,
    onDayChange: () => {},
    showToast: (msg, isErr) => toasts.push({ msg, isErr }),
    invoke: async (cmd, payload) => {
      invokeCalls.push({ cmd, payload });
      return { text: "1. 작업 전 안전점검\n2. 보호구 착용", model: "hermes-test" };
    }
  };

  const ctrl = window.DayrepDoc1UI.createDoc1Controller();
  ctrl.render(container, ctx);

  // "AI 교육내용 생성/개선/추가 옵션 열기" 토글 버튼 클릭하여 옵션 패널 열기
  const toggleBtn = findButtons(container).find((b) => String(b.title).includes("AI 교육내용") || String(b.textContent).includes("교육내용 AI"));
  assert.ok(toggleBtn, "교육내용 AI 생성 버튼이 렌더링되어야 합니다");
  toggleBtn.click();

  // 옵션 패널의 실행 버튼 클릭 (runAiGenerate)
  const runBtn = findButtons(container).find((b) => String(b.textContent).includes("생성 실행") || String(b.textContent).includes("실행") || String(b.title).includes("실행"));
  assert.ok(runBtn, "AI 생성 실행 버튼이 렌더링되어야 합니다");
  runBtn.click();

  await new Promise((r) => setTimeout(r, 20));

  const errToasts = toasts.filter((t) => t.isErr);
  assert.strictEqual(errToasts.length, 0, "오류 토스트가 발생하면 안 됩니다: " + JSON.stringify(errToasts));
  assert.strictEqual(invokeCalls.length, 1, "invoke('ai_generate')가 1회 호출되어야 합니다");
  assert.strictEqual(invokeCalls[0].cmd, "ai_generate");
  assert.strictEqual(invokeCalls[0].payload.engine, "hermes");
  assert.strictEqual(invokeCalls[0].payload.options.endpoint, "http://127.0.0.1:8642/v1/chat/completions");

  console.log("doc1_ai.test.js: all tests passed");
})();
