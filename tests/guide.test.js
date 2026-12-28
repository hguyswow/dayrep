const assert = require("assert");
const fs = require("fs");
const path = require("path");
const guide = require("../src/js/guide");

function countMdItems(mdText) {
  const lines = mdText.split(/\r?\n/);
  const h2 = lines.filter((l) => /^##\s+/.test(l)).length;
  const h3 = lines.filter((l) => /^###\s+/.test(l)).length;
  const qa = lines.filter((l) => /^\*\*Q\./.test(l)).length;
  const tableRows = lines.filter((l) => /^\|[^-]/.test(l)).length - 1; // exclude header
  return { h2, h3, qa, tableRows };
}

function runTests() {
  // 1. 문의처 문자열 고정 테스트
  assert.strictEqual(guide.CONTACT_TEXT, "문의 : hguyswow@gmail.com");
  const indexHtml = fs.readFileSync(path.join(__dirname, "..", "src", "index.html"), "utf8");
  assert.ok(indexHtml.includes('id="sidebar-contact"'), "sidebar-contact element missing");
  assert.ok(indexHtml.includes("문의 : hguyswow@gmail.com"), "contact text missing in index.html");
  assert.ok(!indexHtml.includes("mailto:"), "mailto link must not be present");

  // 2. docs/사용가이드.md <-> GUIDE_SECTIONS 항목 수 대조
  const mdText = fs.readFileSync(path.join(__dirname, "..", "docs", "사용가이드.md"), "utf8");
  const mdCounts = countMdItems(mdText);
  const secCount = guide.GUIDE_SECTIONS.length;
  const subCount = guide.GUIDE_SECTIONS.reduce((acc, s) => acc + (s.subsections ? s.subsections.length : 0), 0);
  const qaCount = guide.GUIDE_SECTIONS.reduce((acc, s) => {
    const topQa = (s.blocks || []).filter((b) => b.type === "qa").length;
    const subQa = (s.subsections || []).reduce(
      (a2, sub) => a2 + (sub.blocks || []).filter((b) => b.type === "qa").length,
      0
    );
    return acc + topQa + subQa;
  }, 0);
  const engineRows = guide.GUIDE_SECTIONS[3].subsections[1].blocks.find((b) => b.type === "table").rows.length;

  assert.strictEqual(secCount, mdCounts.h2, "h2 section count mismatch");
  assert.strictEqual(subCount, mdCounts.h3, "h3 subsection count mismatch");
  assert.strictEqual(qaCount, mdCounts.qa, "FAQ count mismatch");
  assert.strictEqual(engineRows, mdCounts.tableRows, "engine table row count mismatch");

  // 2-1. 섹션 ID 중복 없음 및 7장(주기별 서류) 존재 확인
  const ids = guide.GUIDE_SECTIONS.map((s) => s.id);
  assert.strictEqual(new Set(ids).size, ids.length, "duplicate section id");
  assert.ok(ids.includes("sec-7"), "sec-7 must exist");

  // 2-2. render() 단위 호출 확인 (mock DOM)
  function makeMockEl(tag) {
    return {
      tagName: String(tag || "").toUpperCase(),
      className: "",
      id: "",
      type: "",
      textContent: "",
      children: [],
      attrs: {},
      setAttribute(k, v) { this.attrs[k] = v; },
      addEventListener() {},
      appendChild(c) { this.children.push(c); return c; },
      removeChild(c) {
        const i = this.children.indexOf(c);
        if (i >= 0) this.children.splice(i, 1);
      },
      get firstChild() { return this.children[0] || null; }
    };
  }
  global.document = {
    createTextNode: (t) => ({ nodeType: 3, textContent: t }),
    createElement: (tag) => makeMockEl(tag)
  };
  const container = makeMockEl("div");
  guide.render(container);
  delete global.document;
  assert.strictEqual(container.children.length, 1, "guide.render must append layout");

  // 3. XSS 안전 변환 테스트 (mock DOM)
  const nodes = [];
  global.document = {
    createTextNode: (t) => ({ nodeType: 3, textContent: t }),
    createElement: (tag) => ({ tagName: tag.toUpperCase(), textContent: "" })
  };
  const mockParent = {
    appendChild: (n) => nodes.push(n)
  };
  guide.appendInlineSafe(mockParent, '<script>alert(1)</script>**굵게**`코드`');
  delete global.document;

  assert.ok(!nodes.some((n) => n.tagName === "SCRIPT"), "script element must not be created");
  assert.strictEqual(nodes[0].textContent, "<script>alert(1)</script>");
  assert.strictEqual(nodes[1].tagName, "STRONG");
  assert.strictEqual(nodes[1].textContent, "굵게");
  assert.strictEqual(nodes[2].tagName, "CODE");
  assert.strictEqual(nodes[2].textContent, "코드");

  // 4. API 키 발급 방법 소절 + fold 3개 + 허용 URL 3개 + fold 내부 XSS 방지 테스트
  const keySub = guide.GUIDE_SECTIONS[3].subsections.find(
    (s) => s.title === "API 키 발급 방법 (OpenCode · OpenRouter · Gemini)"
  );
  assert.ok(keySub, "API key guide subsection missing");
  const foldBlocks = (keySub.blocks || []).filter((b) => b.type === "fold");
  assert.strictEqual(foldBlocks.length, 3, "expected 3 fold blocks for API key guide");

  const expectedUrls = [
    "https://opencode.ai/auth",
    "https://openrouter.ai/keys",
    "https://aistudio.google.com/apikey"
  ];
  const foundUrls = foldBlocks.map((fb) => {
    const linkBlk = (fb.blocks || []).find((b) => b.type === "link");
    return linkBlk ? linkBlk.url : "";
  });
  assert.deepStrictEqual(foundUrls, expectedUrls, "allowed guide URLs mismatch");

  // fold 내부 <script> 문자열이 요소로 생성되지 않고 <details>/<a> 규칙 준수 확인
  function walkNodes(el, fn) {
    fn(el);
    (el.children || []).forEach((c) => walkNodes(c, fn));
  }
  const origSummary = foldBlocks[0].blocks[1].text;
  foldBlocks[0].blocks[1].text = "<script>alert(9)</script>안전한 텍스트";
  global.document = {
    createTextNode: (t) => ({ nodeType: 3, textContent: t }),
    createElement: (tag) => makeMockEl(tag)
  };
  const foldContainer = makeMockEl("div");
  guide.render(foldContainer);
  delete global.document;
  foldBlocks[0].blocks[1].text = origSummary;

  const allTags = [];
  walkNodes(foldContainer, (n) => {
    if (n.tagName) allTags.push(n.tagName);
  });
  assert.ok(!allTags.includes("SCRIPT"), "script element must not be created inside fold");
  assert.ok(!allTags.includes("A"), "anchor tag must not be used in guide");
  assert.strictEqual(
    allTags.filter((t) => t === "DETAILS").length,
    3,
    "3 details elements expected"
  );

  console.log("guide.test.js: all tests passed", mdCounts);
}

runTests();
