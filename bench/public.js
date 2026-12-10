// 公开摘要「公开前（误放原件的首版） vs 撤换后（当前批准脱敏版）」实际访问对照。
// 同一份合成巡查：A1 登记东埂主闸闸门观察（含照片说明式原据）→ C1 冻结 S001
// （该观察经 C0001 成为抽查依据）→ A1 发布 P001 首版 → 经办台撤换为脱敏 v2 →
// 390px Chromium 冷开测量脚本+业务响应线路总量（预算 16 KiB）→ 断线恢复 →
// 新观察独立发布 P002 → 撤回 P001 不影响 P002 → 冻结原据保持不变。
import assert from 'node:assert/strict';
import { mkdir, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { chromium } from 'playwright-core';
import { start } from '../repair/http.js';
import { windowOf } from './capture.js';

const BUDGET = 16 * 1024;
const RAW_EVIDENCE = '入口闸无法抬升；现场照片 P-D01-01 显示闸杆断裂';
const FLAWED_SUMMARY = '东埂主闸入口闸无法抬升。经办现场依据：' + RAW_EVIDENCE + '，请农户知悉。';
const CLEAN_TITLE = '东埂主闸检修与绕行提示';
const CLEAN_SUMMARY = '东埂主闸闸门故障，维修岗正在检修；修复复验前请按本村通知绕行，用水安排以公告为准。';
const NEW_TITLE = '北田斗渠限时供水提示';
const NEW_SUMMARY = '北田斗渠当前受东埂主闸检修影响，暂限供水，恢复时间以本村通知为准。';

async function main() {
  const server = start(resolve('dist/split'));
  await new Promise(done => server.listen(0, '127.0.0.1', done));
  const origin = 'http://127.0.0.1:' + server.address().port;
  const report = { budgetBytes: BUDGET, origin, checks: {} };

  async function api(name, options) {
    const response = await fetch(origin + '/api/' + name, options);
    return { status: response.status, data: await response.json(), headers: response.headers };
  }
  let visitKey = 0;
  async function post(body) {
    const key = 'public-bench-' + (++visitKey) + '-' + crypto.randomUUID();
    const result = await api('work', { method: 'POST', headers: {
      'Content-Type': 'application/json', 'X-Visit-Request': key }, body: JSON.stringify(body) });
    assert.equal(result.status, 201, JSON.stringify(result.data));
    return result.data;
  }
  const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH ?? undefined,
    args: ['--no-sandbox', '--disable-dev-shm-usage'] });

  try {
    // ---- 同一份合成巡查：登记闸门观察并冻结市级抽查册 ----
    const gate = await post({ action: 'observe', actor: 'A1', level: 'daily', reach: 'D01',
      finding: 'gate', reading: 0, day: 0, revision: 0, evidence: RAW_EVIDENCE, note: '田埂现场登记' });
    assert.equal(gate.case, 'C0001');
    const sample = await post({ action: 'sample', actor: 'C1', depth: 2, day: 0,
      revision: gate.revision, note: '确认冻结当场受限' });
    assert.equal(sample.sample, 'S001');
    assert.equal(sample.spots, 4);
    const bookBefore = (await api('book?id=S001')).data;
    assert.ok(bookBefore.sample.find(spot => spot.reach === 'D01').basis.includes('C0001'));
    const frozenBefore = (await api('frozen-evidence?id=S001')).data;
    assert.equal(frozenBefore.details[0].blocked[0].evidence, RAW_EVIDENCE);

    // ---- 首版公开摘要（误带经办留存的照片与文字），得到稳定原链接 P001 ----
    const published = await post({ action: 'publish', actor: 'A1', day: 0, revision: sample.revision,
      sourceSeq: gate.revision, conclusion: 'repair', title: '东埂主闸闸门异常告知',
      summary: FLAWED_SUMMARY, note: '公开摘要首版误带原件说明' });
    assert.equal(published.id, 'P001');
    const link = origin + published.link;
    const readerBefore = (await api('public?id=P001')).data;
    assert.equal(readerBefore.status, 'approved');
    assert.match(JSON.stringify(readerBefore), /P-D01-01/);
    report.checks.flawedApiOnlyPublic = Object.keys(readerBefore).sort();

    // ---- 对照一：撤换前，390px Chromium 冷开首版公开摘要 ----
    const beforeWin = await windowOf(browser, true);
    let beforeText = '';
    await beforeWin.phase('撤换前-390冷开首版', async () => {
      await beforeWin.page.goto(link, { waitUntil: 'domcontentloaded' });
      await beforeWin.page.waitForFunction(() => {
        const root = document.getElementById('public-root');
        return root && root.dataset.publicReady === 'approved';
      }, null, { timeout: 9000 });
      beforeText = await beforeWin.page.locator('#public-root').innerText();
    }, true);
    assert.match(beforeText, /P-D01-01/);
    assert.match(beforeText, /闸杆断裂/);
    const beforeReport = await beforeWin.report();
    const beforePhase = beforeReport.phases.at(-1);
    report.before = summarizePhase(beforePhase);
    report.before.wireScriptPlusApi = beforePhase.script.wire + beforePhase.api.wire;
    report.before.errors = beforeReport.errors;
    await beforeWin.close();

    // ---- 经办人在村级工作台办理公开版本复核与撤换（真实 UI） ----
    const desk = await windowOf(browser, false);
    const deskErrors = [];
    desk.page.on('pageerror', error => deskErrors.push(error.message));
    await desk.page.goto(origin + '/field/A1');
    await desk.page.locator('.patrol[data-revision="3"]').waitFor();
    await desk.page.getByRole('button', { name: '公开摘要复核与撤回' }).click();
    await desk.page.locator('[data-public-panel]').waitFor();
    const card = desk.page.locator('[data-public-id="P001"]');
    await card.waitFor();
    await card.locator('.pub-source-evidence').filter({ hasText: RAW_EVIDENCE }).waitFor();
    await card.getByRole('link', { name: /原册 S001/ }).first().waitFor();
    await card.getByRole('button', { name: '撤换摘要' }).click();
    const reviseForm = card.locator('[data-public-form="revise"]');
    await reviseForm.waitFor({ state: 'visible' });
    await reviseForm.getByLabel('公开标题').fill(CLEAN_TITLE);
    await reviseForm.getByLabel('公开摘要').fill(CLEAN_SUMMARY);
    await reviseForm.getByLabel('撤换原因').fill('公开摘要改版：首版误含照片说明与现场原据，撤换为农户可读摘要。');
    await reviseForm.getByRole('button', { name: '确认撤换' }).click();
    await card.locator('[data-public-current][data-public-version="2"]').waitFor();
    await card.locator('[data-public-current]').filter({ hasText: CLEAN_TITLE }).waitFor();

    const readerAfterRevise = (await api('public?id=P001')).data;
    assert.equal(readerAfterRevise.version, 2);
    assert.equal(readerAfterRevise.title, CLEAN_TITLE);
    assert.doesNotMatch(JSON.stringify(readerAfterRevise), /P-D01-01|闸杆断裂|入口闸无法抬升/);

    // ---- 对照二：撤换后，全新 390px 上下文冷开同一原链接，测量线路总量 ----
    const afterWin = await windowOf(browser, true);
    let afterText = '';
    await afterWin.phase('撤换后-390冷开当前摘要', async () => {
      await afterWin.page.goto(link, { waitUntil: 'domcontentloaded' });
      await afterWin.page.waitForFunction(() => {
        const root = document.getElementById('public-root');
        return root && root.dataset.publicReady === 'approved';
      }, null, { timeout: 9000 });
      afterText = await afterWin.page.locator('#public-root').innerText();
    }, true);
    assert.match(afterText, new RegExp(CLEAN_TITLE.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')));
    assert.match(afterText, /维修岗正在检修/);
    for (const leaked of ['P-D01-01', '闸杆断裂', '入口闸无法抬升', '照片']) {
      assert.ok(!afterText.includes(leaked), '撤换后读者页仍出现原件标记：' + leaked);
    }
    const afterReport = await afterWin.report();
    const afterPhase = afterReport.phases.at(-1);
    report.after = summarizePhase(afterPhase);
    report.after.wireScriptPlusApi = afterPhase.script.wire + afterPhase.api.wire;
    report.after.allResourceWire = afterPhase.script.wire + afterPhase.api.wire + afterPhase.other.wire;
    report.after.errors = afterReport.errors;
    assert.ok(report.after.wireScriptPlusApi <= BUDGET,
      '脚本+业务响应线路传输 ' + report.after.wireScriptPlusApi + ' 超过 16 KiB');

    // ---- 断线恢复：中断后取数失败显示重试态，恢复后原链接仍只给当前批准 v2 ----
    await afterWin.offline(true);
    await afterWin.page.evaluate(() => window.dispatchEvent(new Event('online')));
    await afterWin.page.locator('#public-root[data-public-ready="error"]').waitFor();
    await afterWin.offline(false);
    await afterWin.page.evaluate(() => window.dispatchEvent(new Event('online')));
    await afterWin.page.locator('#public-root[data-public-ready="approved"]').waitFor();
    const recoveredText = await afterWin.page.locator('#public-root').innerText();
    assert.match(recoveredText, /维修岗正在检修/);
    assert.ok(!recoveredText.includes('P-D01-01'));
    report.checks.offlineRecovery = 'ok';
    await afterWin.close();

    // ---- 经办人撤回 P001（真实 UI）；随后的新观察必须独立成链、不被前次撤回盖掉 ----
    const liveCard = desk.page.locator('[data-public-id="P001"]');
    await liveCard.getByRole('button', { name: '撤回摘要' }).click();
    const withdrawForm = liveCard.locator('[data-public-form="withdraw"]');
    await withdrawForm.waitFor({ state: 'visible' });
    await withdrawForm.getByLabel('撤回原因').fill('复核撤回：误放原件的首版公开摘要不再对外展示。');
    await withdrawForm.getByRole('button', { name: '确认撤回' }).click();
    await desk.page.locator('[data-public-id="P001"][data-public-status="withdrawn"]').waitFor();
    const ledger = (await api('public-review?actor=A1')).data;
    const p001Ledger = ledger.items.find(item => item.id === 'P001');
    assert.equal(p001Ledger.versions.length, 2);
    assert.equal(p001Ledger.versions[0].kind, 'publish');
    assert.equal(p001Ledger.versions[1].kind, 'revise');
    assert.ok(p001Ledger.withdrawn && p001Ledger.withdrawn.seq >= 5);
    assert.equal(p001Ledger.withdrawals.length, 1);
    assert.ok(p001Ledger.books.some(book => book.book === 'S001'));
    report.checks.ledger = {
      p001Timeline: p001Ledger.versions.map(v => ({ v: v.n, kind: v.kind, day: v.day, seq: v.seq, note: v.note }))
        .concat([{ kind: 'withdraw', day: p001Ledger.withdrawn.day, seq: p001Ledger.withdrawn.seq, reason: p001Ledger.withdrawn.reason }]),
      frozenEntries: p001Ledger.books,
    };

    // 下一次新观察（D02 受限）走自己的公开判断，建立 P002。
    // 此前 UI 撤换（rev4）与 UI 撤回（rev5）都只作用于 P001 线程。
    const nextObservation = await post({ action: 'observe', actor: 'A1', level: 'daily', reach: 'D02',
      finding: 'restricted', reading: 2, day: 0, revision: 5, evidence: '北田斗渠入口仍受主闸影响，水量小',
      note: '新观察独立登记' });
    assert.equal(nextObservation.revision, 6);
    const nextPublic = await post({ action: 'publish', actor: 'A1', day: 0, revision: nextObservation.revision,
      sourceSeq: nextObservation.revision, conclusion: 'restricted', title: NEW_TITLE, summary: NEW_SUMMARY,
      note: '新观察走自己的公开判断' });
    assert.equal(nextPublic.id, 'P002');
    await desk.close();
    assert.deepEqual(deskErrors, []);
    report.checks.deskErrors = deskErrors;

    // ---- 原链接再次打开：P001 已撤回只给撤回说明；P002 独立可见 ----
    const withdrawnWin = await windowOf(browser, true);
    let withdrawnText = '';
    await withdrawnWin.phase('撤回后-原链接再开P001', async () => {
      await withdrawnWin.page.goto(link, { waitUntil: 'domcontentloaded' });
      await withdrawnWin.page.waitForFunction(() => {
        const root = document.getElementById('public-root');
        return root && root.dataset.publicReady === 'withdrawn';
      }, null, { timeout: 9000 });
      withdrawnText = await withdrawnWin.page.locator('#public-root').innerText();
    }, true);
    assert.match(withdrawnText, /公开摘要已撤回/);
    assert.ok(!withdrawnText.includes(CLEAN_TITLE) && !withdrawnText.includes('P-D01-01'));
    const withdrawnReport = await withdrawnWin.report();
    const withdrawnPhase = withdrawnReport.phases.at(-1);
    report.p001WithdrawnVisit = summarizePhase(withdrawnPhase);
    await withdrawnWin.close();

    const p002Win = await windowOf(browser, true);
    let p002Text = '';
    await p002Win.phase('新观察-P002独立冷开', async () => {
      await p002Win.page.goto(origin + '/public/P002', { waitUntil: 'domcontentloaded' });
      await p002Win.page.waitForFunction(() => {
        const root = document.getElementById('public-root');
        return root && root.dataset.publicReady === 'approved';
      }, null, { timeout: 9000 });
      p002Text = await p002Win.page.locator('#public-root').innerText();
    }, true);
    assert.match(p002Text, /北田斗渠限时供水提示/);
    assert.match(p002Text, /暂限供水/);
    const p002Report = await p002Win.report();
    const p002Phase = p002Report.phases.at(-1);
    report.p002Visit = summarizePhase(p002Phase);
    report.p002Visit.wireScriptPlusApi = p002Phase.script.wire + p002Phase.api.wire;
    await p002Win.close();

    // ---- 冻结抽查依据不受公开复核/撤换/撤回与新观察影响 ----
    const bookAfter = (await api('book?id=S001')).data;
    assert.deepEqual(bookAfter, bookBefore);
    const frozenAfter = (await api('frozen-evidence?id=S001')).data;
    assert.deepEqual(frozenAfter, frozenBefore);
    report.checks.frozenBookIntact = true;
    report.checks.independence = 'P001 withdrawn; P002 (new observation seq ' + nextObservation.revision + ') approved at its own link';

    report.result = 'pass';
    await mkdir('var', { recursive: true });
    await writeFile('var/public-check.json', JSON.stringify(report, null, 2) + '\n');
    console.log(JSON.stringify({
      result: 'pass', chromium: browser.version(), budgetBytes: BUDGET,
      budgetKiB: BUDGET / 1024,
      beforeWire: report.before.wireScriptPlusApi,
      afterWire: report.after.wireScriptPlusApi,
      afterWireKiB: Number((report.after.wireScriptPlusApi / 1024).toFixed(2)),
      afterBudgetHeadroomBytes: BUDGET - report.after.wireScriptPlusApi,
      afterAllWire: report.after.allResourceWire,
      p002Wire: report.p002Visit.wireScriptPlusApi,
      afterScript: report.after.scriptValues, afterApi: report.after.apiValues,
      checks: report.checks,
    }, null, 2));
    console.log('对照核验通过：撤换后 390px Chromium 冷开，脚本+业务响应线路传输 '
      + report.after.wireScriptPlusApi + ' B ≤ ' + BUDGET + ' B（16 KiB）。');
  } finally {
    await browser.close();
    server.closeAllConnections();
    await new Promise(done => server.close(done));
  }
}

function summarizePhase(phase) {
  return { ms: phase.ms, overflow: phase.overflow,
    scriptBody: phase.script.body, scriptWire: phase.script.wire, scriptValues: phase.script.values,
    apiBody: phase.api.body, apiWire: phase.api.wire, apiValues: phase.api.values,
    otherWire: phase.other.wire };
}

main().catch(error => {
  console.error('公开摘要对照核验失败：', error);
  process.exitCode = 1;
});
