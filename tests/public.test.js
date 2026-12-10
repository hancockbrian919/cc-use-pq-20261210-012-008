import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { apply, blank } from '../repair/work.js';
import { publicReader, publicReview } from '../inspection/public.js';
import { manifest } from '../repair/views.js';
import { start } from '../repair/http.js';
import { build } from '../bench/build.js';

const RAW_EVIDENCE = '入口闸无法抬升；现场照片 P-D01-01 显示闸杆断裂';
const observeGate = { actor: 'A1', action: 'observe', reach: 'D01', level: 'daily', finding: 'gate',
  reading: 0, day: 0, evidence: RAW_EVIDENCE, note: '田埂现场登记' };
const flawedSummary = '东埂主闸入口闸无法抬升。经办现场依据：' + RAW_EVIDENCE + '，请农户知悉。';
const cleanSummary = '东埂主闸闸门故障，维修岗正在检修；修复复验前请按本村通知绕行，用水安排以公告为准。';

function go(state, body) {
  return apply(state, { revision: state.revision, day: state.day, ...body });
}

function seeded() {
  let state = blank();
  state = go(state, observeGate).state;                       // 第 1 版：D01 闸门观察 → C0001
  state = go(state, { actor: 'C1', action: 'sample', depth: 2, day: 0,
    note: '确认冻结当场受限' }).state;                        // 冻结 S001，D01 以 C0001 为依据
  return state;
}

test('公开线程按观察版次独立建立，读者视图只有白名单公开字段', () => {
  let state = seeded();
  const published = go(state, { actor: 'A1', action: 'publish', day: 0, sourceSeq: 1,
    conclusion: 'repair', title: '东埂主闸闸门异常告知', summary: flawedSummary,
    note: '公开摘要首版误带原件说明' });
  state = published.state;
  assert.equal(published.receipt.id, 'P001');
  assert.equal(published.receipt.link, '/public/P001');
  const reader = publicReader(state, 'P001');
  assert.equal(reader.status, 'approved');
  assert.equal(reader.version, 1);
  assert.equal(reader.conclusionLabel, '设施检修中');
  for (const forbidden of ['evidence', 'note', 'sourceSeq', 'case', 'measure', 'reading', 'actor', 'books']) {
    assert.equal(Object.hasOwn(reader, forbidden), false, '读者响应不得带 ' + forbidden);
  }
  assert.match(JSON.stringify(reader), /照片 P-D01-01/); // 首版误放的文字确实进入了公开摘要文本
  const review = publicReview(state, 'A1');
  assert.equal(review.items.length, 1);
  assert.equal(review.items[0].source.evidence, RAW_EVIDENCE); // 经办台账仍能看到采用原件
  assert.deepEqual(review.items[0].books.map(b => b.book), ['S001', 'S001']);
  assert.ok(review.items[0].books.every(b => b.entry === '/audit?id=S001'));
  assert.deepEqual(review.items[0].books.map(b => b.reach), ['D01', 'D02']);
});

test('同一观察不能重复建链；非经办岗位不能办理', () => {
  let state = seeded();
  state = go(state, { actor: 'A1', action: 'publish', day: 0, sourceSeq: 1,
    conclusion: 'repair', title: 't', summary: '首版摘要', note: '发布' }).state;
  assert.throws(() => go(state, { actor: 'A1', action: 'publish', day: 0, sourceSeq: 1,
    conclusion: 'normal', title: 't2', summary: '重复', note: '再发' }),
    error => error.code === 'public-exists' && error.facts.id === 'P001');
  assert.throws(() => go(state, { actor: 'B1', action: 'revise', day: 0, id: 'P001',
    conclusion: 'normal', title: 't', summary: '越权撤换', note: 'x' }),
    error => error.code === 'scope' && error.status === 403);
  assert.throws(() => publicReview(state, 'T1'), error => error.code === 'scope');
  assert.throws(() => publicReader(state, 'P999'), error => error.code === 'missing' && error.status === 404);
});

test('原链接撤换追加版本，读者只见当前批准摘要，台账保留采用与撤换轨迹', () => {
  let state = seeded();
  state = go(state, { actor: 'A1', action: 'publish', day: 0, sourceSeq: 1,
    conclusion: 'repair', title: '旧标题', summary: flawedSummary, note: '首版误带原件' }).state;
  const revised = go(state, { actor: 'A1', action: 'revise', day: 0, id: 'P001',
    conclusion: 'repair', title: '东埂主闸检修与绕行提示', summary: cleanSummary,
    note: '按公开摘要改版撤换为农户可读摘要' });
  state = revised.state;
  assert.equal(revised.receipt.version, 2);
  const reader = publicReader(state, 'P001');
  assert.equal(reader.version, 2);
  assert.equal(reader.title, '东埂主闸检修与绕行提示');
  assert.equal(reader.summary, cleanSummary);
  const wire = JSON.stringify(reader);
  assert.doesNotMatch(wire, /P-D01-01/);
  assert.doesNotMatch(wire, /闸杆断裂/);
  assert.doesNotMatch(wire, /入口闸无法抬升/);
  const item = publicReview(state, 'A1').items[0];
  assert.equal(item.versions.length, 2);
  assert.equal(item.versions[0].n, 1);
  assert.equal(item.versions[0].kind, 'publish');
  assert.equal(item.versions[0].note, '首版误带原件');
  assert.equal(item.versions[1].n, 2);
  assert.equal(item.versions[1].kind, 'revise');
  assert.match(item.versions[1].note, /撤换/);
  assert.equal(Object.hasOwn(item.versions[0], 'superseded'), false); // 台账快照只保留轨迹字段
  const frozen = manifest(state, 'S001', true);
  assert.equal(frozen.details[0].blocked[0].evidence, RAW_EVIDENCE); // 已冻依据不被公开撤换改动
});

test('撤回后原链接只给撤回说明；撤回不盖掉新观察自己的公开链接', () => {
  let state = seeded();
  state = go(state, { actor: 'A1', action: 'publish', day: 0, sourceSeq: 1,
    conclusion: 'repair', title: '闸门告知', summary: flawedSummary, note: '首版' }).state;
  state = go(state, { actor: 'A1', action: 'revise', day: 0, id: 'P001',
    conclusion: 'repair', title: '脱敏标题', summary: cleanSummary, note: '撤换脱敏' }).state;
  // 下一次新观察（D02 受限）走自己的公开判断，建立独立 P002。
  state = go(state, { actor: 'A1', action: 'observe', reach: 'D02', level: 'daily',
    finding: 'restricted', reading: 2, day: 0, evidence: '北田斗渠入口水量小', note: '新观察独立登记' }).state;
  state = go(state, { actor: 'A1', action: 'publish', day: 0, sourceSeq: 5,
    conclusion: 'restricted', title: '北田斗渠限时供水提示', summary: '北田斗渠暂限供水，恢复时间以通知为准。',
    note: '新观察自己的公开判断' }).state;
  assert.equal(publicReader(state, 'P002').status, 'approved');
  // 撤回前次闸门线程 P001。
  state = go(state, { actor: 'A1', action: 'withdraw', day: 0, id: 'P001',
    note: '复核撤回误放原件的旧公开版本' }).state;
  const oldLink = publicReader(state, 'P001');
  assert.equal(oldLink.status, 'withdrawn');
  assert.equal(Object.hasOwn(oldLink, 'summary'), false);
  assert.equal(Object.hasOwn(oldLink, 'title'), false);
  assert.doesNotMatch(JSON.stringify(oldLink), /脱敏标题|照片|P-D01-01/);
  const newLink = publicReader(state, 'P002');
  assert.equal(newLink.status, 'approved');
  assert.equal(newLink.version, 1);
  assert.equal(newLink.title, '北田斗渠限时供水提示');
  assert.match(newLink.summary, /暂限供水/);
  const review = publicReview(state, 'A1');
  assert.deepEqual(review.items.map(item => item.id), ['P001', 'P002']);
  assert.equal(review.items[0].status, 'withdrawn');
  assert.equal(review.items[0].withdrawn.seq, 7);
  assert.equal(review.items[1].status, 'approved');
  assert.equal(review.items[1].withdrawn, null);
  // 撤回后允许在原链接撤换重新公开。
  state = go(state, { actor: 'A1', action: 'revise', day: 0, id: 'P001',
    conclusion: 'normal', title: '闸门已恢复通告', summary: '东埂主闸检修完成，供水恢复正常。',
    note: '复核后重新公开' }).state;
  const republishedReview = publicReview(state, 'A1').items[0];
  assert.equal(publicReader(state, 'P001').status, 'approved');
  assert.equal(publicReader(state, 'P001').version, 3);
  assert.equal(publicReader(state, 'P002').version, 1);
  assert.equal(republishedReview.withdrawals.length, 1);
  assert.equal(republishedReview.withdrawals[0].reason, '复核撤回误放原件的旧公开版本');
  assert.equal(republishedReview.versions.length, 3);
});

test('HTTP 读者入口只回公开内容，复核入口与独立轻量页面可访问且远低于 16 KiB', async () => {
  const folder = await mkdtemp(join(tmpdir(), 'canal-public-'));
  const { public: built } = await build(folder);
  const server = start(join(folder, 'split')).listen(0, '127.0.0.1');
  await once(server, 'listening');
  const origin = 'http://127.0.0.1:' + server.address().port;
  try {
    const raw = (name, options) => fetch(origin + name, options);
    const get = async (name, options) => {
      const response = await raw('/api/' + name, options);
      return { code: response.status, body: await response.json(), headers: response.headers };
    };
    const post = (key, body) => get('work', { method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Visit-Request': key }, body: JSON.stringify(body) });
    assert.equal((await get('public?id=P001')).code, 404);
    await post('p-observe', { ...observeGate, revision: 0 });
    await post('p-sample', { actor: 'C1', action: 'sample', depth: 2, day: 0, revision: 1, note: '冻结' });
    const published = await post('p-publish', { actor: 'A1', action: 'publish', day: 0, sourceSeq: 1,
      revision: 2, conclusion: 'repair', title: '闸门告知', summary: flawedSummary, note: '首版' });
    assert.equal(published.code, 201);
    assert.equal(published.body.id, 'P001');
    const reader = await get('public?id=P001');
    assert.equal(reader.code, 200);
    assert.equal(reader.body.version, 1);
    assert.equal(reader.headers.get('etag'), '"public-P001-approved-1"');
    const revalidated = await raw('/api/public?id=P001', { headers: { 'If-None-Match': reader.headers.get('etag') } });
    assert.equal(revalidated.status, 304);
    assert.equal(await revalidated.text(), '');
    assert.equal((await get('public/P001')).body.id, 'P001');
    assert.equal((await get('public-summary?id=P001')).body.status, 'approved');
    const review = await get('public-review?actor=A1');
    assert.equal(review.code, 200);
    assert.equal(review.body.items[0].books[0].book, 'S001');
    assert.equal((await get('public-review?actor=T1')).code, 403);
    const revised = await post('p-revise', { actor: 'A1', action: 'revise', day: 0, id: 'P001',
      revision: 3, conclusion: 'repair', title: '脱敏标题', summary: cleanSummary, note: '撤换' });
    assert.equal(revised.code, 201);
    const after = await get('public?id=P001');
    assert.equal(after.body.version, 2);
    assert.doesNotMatch(JSON.stringify(after.body), /P-D01-01|闸杆断裂/);
    const page = await raw('/public/P001');
    assert.equal(page.status, 200);
    assert.match(page.headers.get('content-type'), /^text\/html/);
    const html = await page.text();
    assert.ok(html.includes(built.split.entry));
    assert.ok(!html.includes('__ENTRY__'));
    const script = await raw(built.split.entry);
    assert.equal(script.status, 200);
    const scriptText = await script.text();
    assert.match(script.headers.get('cache-control'), /immutable/);
    assert.equal(built.split.chunks.length, 1);
    assert.deepEqual(built.split.chunks[0].modules, ['portal/public.js']);
    // 脚本正文 + 业务响应正文的确定性预算（浏览器线路量另含响应头，bench/public.js 实测）。
    const bodyBytes = Buffer.byteLength(JSON.stringify(after.body));
    assert.ok(Buffer.byteLength(scriptText) + bodyBytes < 12000,
      '公开冷开脚本与业务响应正文应远低于 16 KiB 预算');
    const withdrawn = await post('p-withdraw', { actor: 'A1', action: 'withdraw', day: 0, id: 'P001',
      revision: 4, note: '撤回' });
    assert.equal(withdrawn.code, 201);
    assert.equal((await get('public?id=P001')).body.status, 'withdrawn');
    assert.equal((await raw('/public/P001', { method: 'POST' })).status, 405);
  } finally {
    const closed = once(server, 'close');
    server.close();
    await closed;
    await rm(folder, { recursive: true, force: true });
  }
});
