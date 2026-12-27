const assert = require("assert");
const scApi = require("../src/js/sc_api.js");

async function runTests() {
  // 1. 라우트 매핑 & 정규식 앵커 검증 (/api/months/1 vs /api/months/1/items/2)
  const r1 = scApi.matchRoute("GET", "/api/sites");
  assert.strictEqual(r1.cmd, "periodic_list_sites");

  const r2 = scApi.matchRoute("PUT", "/api/sites/12/opening");
  assert.strictEqual(r2.cmd, "periodic_update_opening");
  assert.deepStrictEqual(r2.buildArgs(r2.match, { "1": 100 }), { id: 12, payload: { "1": 100 } });

  const r3 = scApi.matchRoute("GET", "/api/months/7");
  assert.strictEqual(r3.cmd, "periodic_get_month");
  assert.deepStrictEqual(r3.buildArgs(r3.match), { id: 7 });

  const r4 = scApi.matchRoute("PUT", "/api/months/7/items/99");
  assert.strictEqual(r4.cmd, "periodic_update_item");
  assert.deepStrictEqual(r4.buildArgs(r4.match, { amount: 500 }), { monthId: 7, itemId: 99, payload: { amount: 500 } });

  const r5 = scApi.matchRoute("POST", "/api/months/7/pull-previous");
  assert.strictEqual(r5.cmd, "periodic_pull_previous");
  assert.deepStrictEqual(r5.buildArgs(r5.match, { progress: true }), { monthId: 7, payload: { progress: true } });

  // 사진 라우트 매핑
  const pUp = scApi.matchRoute("POST", "/api/months/7/photos");
  assert.strictEqual(pUp.cmd, "periodic_upload_photo");
  assert.deepStrictEqual(pUp.buildArgs(pUp.match, { file_name: "a.jpg" }), { monthId: 7, payload: { file_name: "a.jpg" } });

  const pPut = scApi.matchRoute("PUT", "/api/photos/12");
  assert.strictEqual(pPut.cmd, "periodic_update_photo");
  assert.deepStrictEqual(pPut.buildArgs(pPut.match, { rotation: 90 }), { pid: 12, payload: { rotation: 90 } });

  const pDel = scApi.matchRoute("DELETE", "/api/photos/12");
  assert.strictEqual(pDel.cmd, "periodic_delete_photo");
  assert.deepStrictEqual(pDel.buildArgs(pDel.match), { pid: 12 });

  const pLink = scApi.matchRoute("PUT", "/api/photos/15/site-links");
  assert.strictEqual(pLink.cmd, "periodic_photo_site_links");
  assert.deepStrictEqual(pLink.buildArgs(pLink.match, { site_ids: [1, 2] }), { evId: 15, payload: { site_ids: [1, 2] } });

  const pOrd = scApi.matchRoute("PUT", "/api/months/7/photos/order");
  assert.strictEqual(pOrd.cmd, "periodic_photos_order");
  assert.deepStrictEqual(pOrd.buildArgs(pOrd.match, { kind: "site", ids: [2, 1] }), { monthId: 7, payload: { kind: "site", ids: [2, 1] } });

  const pImg = scApi.matchRoute("GET", "/api/photos/12/image?mode=thumb");
  assert.strictEqual(pImg.cmd, "periodic_photo_image");
  assert.deepStrictEqual(pImg.buildArgs(pImg.match, null, pImg.query), { pid: 12, mode: "thumb" });

  const pImgDef = scApi.matchRoute("GET", "/api/photos/12/image");
  assert.deepStrictEqual(pImgDef.buildArgs(pImgDef.match, null, pImgDef.query), { pid: 12, mode: "original" });

  // 서명 라우트 매핑
  const sUp = scApi.matchRoute("POST", "/api/sites/3/signature/safety");
  assert.strictEqual(sUp.cmd, "periodic_upload_signature");
  assert.deepStrictEqual(sUp.buildArgs(sUp.match, { file_name: "s.png" }), { siteId: 3, role: "safety", payload: { file_name: "s.png" } });

  const sDel = scApi.matchRoute("DELETE", "/api/sites/3/signature/site");
  assert.strictEqual(sDel.cmd, "periodic_delete_signature");
  assert.deepStrictEqual(sDel.buildArgs(sDel.match), { siteId: 3, role: "site" });

  const sAdj = scApi.matchRoute("PUT", "/api/sites/3/signature/safety/adjust");
  assert.strictEqual(sAdj.cmd, "periodic_adjust_signature");
  assert.deepStrictEqual(sAdj.buildArgs(sAdj.match, { dx: 5 }), { siteId: 3, role: "safety", payload: { dx: 5 } });

  const sGet = scApi.matchRoute("GET", "/api/sites/3/signature/site");
  assert.strictEqual(sGet.cmd, "periodic_get_signature");
  assert.deepStrictEqual(sGet.buildArgs(sGet.match), { siteId: 3, role: "site" });

  // 증빙보드 라우트 매핑
  const ebPost = scApi.matchRoute("POST", "/api/months/7/evidence-boards");
  assert.strictEqual(ebPost.cmd, "periodic_create_evidence_board");
  assert.deepStrictEqual(ebPost.buildArgs(ebPost.match, { name: "보드1" }), { monthId: 7, payload: { name: "보드1" } });

  const ebPut = scApi.matchRoute("PUT", "/api/evidence-boards/9");
  assert.strictEqual(ebPut.cmd, "periodic_update_evidence_board");
  assert.deepStrictEqual(ebPut.buildArgs(ebPut.match, { per_page: 2 }), { bid: 9, payload: { per_page: 2 } });

  const ebDel = scApi.matchRoute("DELETE", "/api/evidence-boards/9");
  assert.strictEqual(ebDel.cmd, "periodic_delete_evidence_board");
  assert.deepStrictEqual(ebDel.buildArgs(ebDel.match), { bid: 9 });

  const chkRoute = scApi.matchRoute("GET", "/api/months/7/checklist");
  assert.strictEqual(chkRoute.cmd, "periodic_checklist");
  assert.deepStrictEqual(chkRoute.buildArgs(chkRoute.match), { monthId: 7 });

  // 비정수 ID 거부
  assert.strictEqual(scApi.matchRoute("GET", "/api/months/abc"), null);
  assert.strictEqual(scApi.matchRoute("GET", "/api/sites/1/extra"), null);

  // 2. 미지원 경로 501 ("준비 중")
  await assert.rejects(
    () => scApi("POST", "/api/months/1/ai/analyze", {}),
    (err) => err.status === 501 && err.detail === "준비 중"
  );
  await assert.rejects(
    () => scApi("GET", "/api/months/1/export"),
    (err) => err.status === 501 && err.detail === "준비 중"
  );

  // 3. Rust JSON 오류 파싱 & 비JSON 폴백
  const p409 = scApi.parseTauriError(JSON.stringify({ status: 409, detail: { msg: "중복", existing_month_id: 5 } }));
  assert.strictEqual(p409.status, 409);
  assert.strictEqual(p409.detail.existing_month_id, 5);

  const p500 = scApi.parseTauriError("plain error string");
  assert.strictEqual(p500.status, 500);
  assert.strictEqual(p500.detail, "plain error string");

  // 4. mock invoke 전달 & 오류 전파
  const fakeRes = await scApi("POST", "/api/sites", { name: "테스트" }, async (cmd, args) => ({ cmd, args }));
  assert.strictEqual(fakeRes.cmd, "periodic_create_site");
  assert.deepStrictEqual(fakeRes.args, { payload: { name: "테스트" } });

  await assert.rejects(
    () => scApi("GET", "/api/sites/99", null, async () => {
      throw JSON.stringify({ status: 404, detail: "현장을 찾을 수 없습니다." });
    }),
    (err) => err.status === 404 && err.detail === "현장을 찾을 수 없습니다."
  );

  console.log("sc_api.test.js: all tests passed");
}

runTests().catch((err) => {
  console.error(err);
  process.exit(1);
});
