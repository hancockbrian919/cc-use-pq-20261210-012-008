import { action, choose, entry, field, formAction, grid, node, notice, panel } from './widgets.js';
import { encode, load, write } from './client.js';

const CONCLUSIONS = [
  ['normal', '通水正常'], ['repair', '设施检修中'], ['restricted', '供水受限'], ['anomaly', '异常处置中'],
];
const DEFAULT_CONCLUSION = { clear: 'normal', restricted: 'restricted', gate: 'repair', silt: 'anomaly', erosion: 'anomaly' };
const ROLE_LABELS = { observed: '原观察版本', 'basis-case': '受限案卷依据' };

function conclusionControl(selected) {
  return choose('conclusion', CONCLUSIONS, selected ?? 'normal');
}
function summaryControl(value) {
  const control = node('textarea', { name: 'summary', required: true, maxlength: '200', rows: 3,
    placeholder: '面向农户的结论摘要；只写可公开的结论与安排，不要粘贴现场依据原文或照片说明' });
  control.value = value ?? '';
  return control;
}
function commitForm(form, button, perform) {
  formAction(form, button, async values => {
    try { await perform(values); }
    catch (error) {
      const box = form.parentElement?.querySelector('[data-form-feedback]');
      if (box) box.replaceChildren(notice(error.message, true));
      else throw error;
    }
  });
}

// 发布或撤换共用的公开摘要表单；撤换时预填当前版本，发布时按观察结论给默认公开判断。
function summaryForm(options) {
  const { kind, revision, day, actor, sourceSeq, id, initial, noteLabel, submitText, onDone } = options;
  const feedbackBox = node('div', { 'data-form-feedback': '', 'aria-live': 'polite' });
  const go = action(submitText, 'submit');
  const form = node('form', { 'data-public-form': kind },
    field('公开结论', conclusionControl(initial?.conclusion ?? 'normal')),
    field('公开标题', entry('title', initial?.title ?? '', { maxlength: '40', placeholder: '一句话标题，如：东埂主闸检修与绕行提示' })),
    field('公开摘要', summaryControl(initial?.summary ?? '')),
    field(noteLabel, entry('note', '', { maxlength: '120', placeholder: '1 至 120 字办理说明' })),
    node('div', { class: 'actions' }, go), feedbackBox);
  commitForm(form, go, async values => {
    const body = { action: kind === 'publish' ? 'publish' : 'revise', actor, revision, day,
      conclusion: values.conclusion, title: values.title.trim(), summary: values.summary.trim(),
      note: values.note.trim() };
    if (kind === 'publish') body.sourceSeq = Number(sourceSeq);
    else body.id = id;
    const receipt = await write(body);
    feedbackBox.replaceChildren(notice('已办理 · 公开版本 v' + receipt.version + ' · 台账第 ' + receipt.revision + ' 版'));
    await onDone();
  });
  return form;
}

function withdrawForm(options) {
  const { revision, day, actor, id, onDone } = options;
  const feedbackBox = node('div', { 'data-form-feedback': '', 'aria-live': 'polite' });
  const go = action('确认撤回', 'submit');
  const form = node('form', { 'data-public-form': 'withdraw' },
    field('撤回原因', entry('note', '', { maxlength: '120', required: true,
      placeholder: '如：首版误含经办留存的照片说明与现场原据' })),
    node('div', { class: 'actions' }, go), feedbackBox);
  commitForm(form, go, async values => {
    const receipt = await write({ action: 'withdraw', actor, revision, day, id, note: values.note.trim() });
    feedbackBox.replaceChildren(notice('撤回已办理 · 台账第 ' + receipt.revision + ' 版；原链接只显示撤回说明。'));
    await onDone();
  });
  return form;
}

function bookEntries(thread) {
  if (!thread.books.length) {
    return notice('该观察尚未被已冻抽查册引用；市级冻结抽查后，可在原册核查入口核对。');
  }
  return node('div', { class: 'actions', 'data-frozen-books': '' },
    node('span', { class: 'quiet' }, '已冻抽查依据（原册核查入口）：'),
    ...thread.books.map(book => node('a', { class: 'jump-link', href: book.entry },
      '原册 ' + book.book + ' · ' + book.name + '（' + book.roles.map(role => ROLE_LABELS[role] ?? role).join('、') + '）')));
}

function timeline(thread) {
  const withdrawalRecords = thread.withdrawals ?? (thread.withdrawn ? [thread.withdrawn] : []);
  const rows = [
    ...thread.versions.map(version => ({ seq: version.seq, row: [
      'v' + version.n + ' · ' + (version.kind === 'publish' ? '复核首发' : '撤换'),
      '第 ' + version.day + ' 日', '第 ' + version.seq + ' 版', version.actor, version.title, version.note || '—'] })),
    ...withdrawalRecords.map(record => ({ seq: record.seq, row: [
      '撤回', '第 ' + record.day + ' 日', '第 ' + record.seq + ' 版', record.actor, '—', record.reason] })),
  ].sort((a, b) => a.seq - b.seq).map(item => item.row);
  return grid('公开版本轨迹', ['版本/动作', '现场日', '台账版次', '经办岗', '公开标题', '办理说明'], rows);
}

function threadCard(thread, ctx) {
  const current = thread.versions[thread.current - 1];
  const reviseSlot = node('div', { hidden: true, 'data-revise-slot': '' });
  const withdrawSlot = node('div', { hidden: true, 'data-withdraw-slot': '' });
  const reviseButton = action(thread.status === 'withdrawn' ? '撤换并重新公开' : '撤换摘要');
  const withdrawButton = action('撤回摘要');
  reviseButton.addEventListener('click', () => {
    reviseSlot.replaceChildren(summaryForm({
      kind: 'revise', ...ctx, id: thread.id, initial: current, noteLabel: '撤换原因',
      submitText: '确认撤换', onDone: ctx.refresh,
    }));
    reviseSlot.hidden = false;
    reviseButton.hidden = true;
  });
  withdrawButton.addEventListener('click', () => {
    withdrawSlot.replaceChildren(withdrawForm({ ...ctx, id: thread.id, onDone: ctx.refresh }));
    withdrawSlot.hidden = false;
    withdrawButton.hidden = true;
  });
  const statusText = thread.status === 'approved' ? '当前批准公开中（v' + thread.current + '）' : '已撤回（最后内容版本 v' + thread.current + '）';
  return node('section', { class: 'panel', 'data-public-id': thread.id,
    'data-public-status': thread.status, 'data-public-current-version': String(thread.current) },
    node('h3', {}, thread.id + ' · ' + thread.facility),
    node('p', {}, node('strong', {}, statusText)),
    node('p', {}, '农户原链接：', node('a', { href: thread.link, target: '_blank', rel: 'noopener', 'data-public-link': thread.id },
      location.origin + thread.link)),
    node('p', { class: 'quiet' }, '曾采用材料：观察第 ' + thread.source.seq + ' 版 · 第 ' + thread.source.day + ' 日 · '
      + thread.source.findingLabel + (thread.source.case ? ' · 关联案卷 ' + thread.source.case : '') + ' · 经办岗 ' + thread.source.actor),
    node('p', { class: 'pub-source-evidence' }, '经办留存原据（不在读者响应中）：' + thread.source.evidence),
    bookEntries(thread),
    thread.status === 'approved'
      ? node('div', { class: 'notice', 'data-public-current': '', 'data-public-version': String(current.n) },
          node('strong', {}, '当前对外摘要（' + current.conclusionLabel + '）：'),
          node('p', {}, current.title), node('p', {}, current.summary))
      : node('div', { class: 'warning', 'data-public-withdrawn': '' },
          node('strong', {}, '该链接已撤回，读者端不再展示任何历史摘要内容。'),
          thread.withdrawn ? node('p', {}, '撤回时间：现场第 ' + thread.withdrawn.day + ' 日 · 台账第 ' + thread.withdrawn.seq + ' 版；原因：' + thread.withdrawn.reason) : null),
    timeline(thread),
    node('div', { class: 'actions' }, reviseButton, ...(thread.status === 'approved' ? [withdrawButton] : [])),
    reviseSlot, withdrawSlot);
}

function sourceCard(source, ctx) {
  const slot = node('div', { hidden: true, 'data-publish-slot': '' });
  const button = action('复核并发布公开摘要');
  button.addEventListener('click', () => {
    slot.replaceChildren(summaryForm({
      kind: 'publish', ...ctx, sourceSeq: source.seq,
      initial: { conclusion: DEFAULT_CONCLUSION[source.outcome] ?? 'anomaly', title: source.name + '巡查情况', summary: '' },
      noteLabel: '复核说明', submitText: '复核通过并发布', onDone: ctx.refresh,
    }));
    slot.hidden = false;
    button.hidden = true;
  });
  return panel(node('h3', {}, '观察第 ' + source.seq + ' 版 · ' + source.name + ' · 第 ' + source.day + ' 日'),
    node('p', {}, '巡查结论：' + source.findingLabel + (source.case ? ' · 关联案卷 ' + source.case : '')),
    node('p', { class: 'pub-source-evidence' }, '现场依据（经办留存）：' + source.evidence),
    node('p', { class: 'quiet' }, '这条观察尚未建立公开链接；发布后获得独立原链接，后续撤换/撤回只作用于该链接。'),
    node('div', { class: 'actions' }, button), slot);
}

export async function mountPublicReview(slot, actor, signal) {
  const feedback = node('div', { 'aria-live': 'polite' });
  const list = node('div');
  const root = node('div', { 'data-public-panel': '1' },
    node('p', { class: 'quiet' }, '公开摘要改版后，农户原链接只展示此处复核批准的标题、结论与摘要；现场依据原文、照片说明和读数由经办岗位留存，并在市级冻结抽查的原册核查入口核对。'),
    feedback, list);
  slot.replaceChildren(root);
  let data;
  async function refresh() {
    data = await load('public-review?' + encode({ actor }), signal);
    if (signal.aborted) return;
    feedback.replaceChildren();
    const ctx = { revision: data.revision, day: data.day, actor, refresh };
    const pending = data.sources.filter(source => !source.publicId);
    list.replaceChildren(
      panel(node('h2', {}, '新观察的公开判断'),
        pending.length
          ? node('div', {}, ...pending.map(source => sourceCard(source, ctx)))
          : notice('当前没有待发布的新观察。每条新登记观察都会在这里单独走一次公开判断。')),
      panel(node('h2', {}, '公开版本复核、撤换与撤回'),
        data.items.length
          ? node('div', {}, ...data.items.map(thread => threadCard(thread, ctx)))
          : notice('还没有发布过公开摘要。先在上方为一条闸门或渠系观察复核发布。')));
  }
  await refresh();
}
