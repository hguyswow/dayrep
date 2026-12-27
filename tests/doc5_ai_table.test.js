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
      contains: (c) => classSet.has(c),
      toggle: (c, f) => { if (f === undefined ? !classSet.has(c) : f) classSet.add(c); else classSet.delete(c); }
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
    scrollIntoView: () => {},
    querySelector: () => null,
    querySelectorAll: () => [],
    removeAttribute: () => {},
    focus: () => {},
    contains: () => false,
    closest: () => null,
    removeChild: () => {},
    insertAdjacentElement: () => {}
  };
  return node;
}

global.window = global;
global.document = {
  addEventListener: () => {},
  removeEventListener: () => {},
  createElement: (tag) => makeNode(tag),
  createTextNode: (txt) => ({ nodeType: 3, textContent: String(txt || "") }),
  activeElement: null
};
global.getComputedStyle = () => ({ fontSize: "12px", lineHeight: "16px" });

global.localStorage = { _m: {}, getItem(k) { return this._m[k] === undefined ? null : this._m[k]; }, setItem(k, v) { this._m[k] = String(v); }, removeItem(k) { delete this._m[k]; } };
window.DayrepCarryover = require("../src/js/carryover.js");
window.DayrepAiPrompts = require("../src/js/ai_prompts.js");
window.DayrepHeadcount = require("../src/js/headcount.js");
try { window.DayrepRiskLibrary = require("../src/js/risk_library.js"); } catch (_) {}
require("../src/js/doc5.js");

function findAll(node, pred, out = []) {
  if (!node) return out;
  if (pred(node)) out.push(node);
  if (Array.isArray(node.children)) node.children.forEach((ch) => findAll(ch, pred, out));
  return out;
}

(async () => {
  const invokeCalls = [];
  const toasts = [];
  const container = makeNode("div");
  const settings = window.DayrepCarryover.createDefaultSettings({
    ai: { engine: "hermes", hermesEndpoint: "http://127.0.0.1:8642/v1/chat/completions", endpoints: { hermes: { baseUrl: "", model: "hermes-test" } } }
  });
  const dayData = {
    date: "2026-12-14",
    eduLog: { workType: "철근작업", contents: "", categories: [], participants: [], methods: [], instructor: {}, place: "현장", note: "" },
    tbmLog: { workSection: "지하1층 철근", riskRows: [] },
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
      return { text: "[]", model: "hermes-test" };
    }
  };
  const ctrl = window.DayrepDoc5UI.createDoc5Controller();
  ctrl.render(container, ctx);

  const tableBtn = findAll(container, (n) => n.tagName === "BUTTON" && String(n.title).includes("전체 AI 생성"))[0];
  assert.ok(tableBtn, "금일 작업구간 칸에 전체 AI 생성 버튼이 있어야 합니다");
  tableBtn.click();

  const sel = findAll(container, (n) => n.tagName === "SELECT" && String(n.title).includes("행 수") && n.className === "doc5-ai-row-select")
    .find((n) => n !== undefined);
  assert.ok(sel, "행 수 선택 select 가 메뉴에 있어야 합니다");

  const runBtn = findAll(container, (n) => n.tagName === "BUTTON" && n.textContent === "생성")[0];
  assert.ok(runBtn, "메뉴의 생성 버튼이 있어야 합니다");
  runBtn.click();
  await new Promise((r) => setTimeout(r, 30));

  const errToasts = toasts.filter((t) => t.isErr && String(t.msg).includes("Error"));
  assert.strictEqual(errToasts.length, 0, "ReferenceError 등 코드 오류 토스트가 없어야 합니다: " + JSON.stringify(toasts));
  assert.ok(invokeCalls.length >= 1, "ai_generate 가 호출되어야 합니다");
  assert.strictEqual(invokeCalls[0].cmd, "ai_generate");
  console.log("doc5_ai_table.test.js: all tests passed");
})().catch((e) => { console.error(e); process.exit(1); });
