// 农户公开摘要的独立轻量入口：不依赖工作台模块，不读取任何经办原据。
// 页面只渲染 /api/public 返回的白名单公开字段；每次打开都向业务接口取当前批准版本，
// 因此原链接在撤换、撤回、断线恢复后都只会呈现当前公开摘要。
const root = document.getElementById('public-root');

function node(tag, attributes = {}, ...children) {
  const target = document.createElement(tag);
  for (const [key, value] of Object.entries(attributes)) {
    if (value != null && value !== false) target.setAttribute(key, value === true ? '' : value);
  }
  for (const child of children.flat(Infinity)) {
    if (child != null && child !== false) target.append(child);
  }
  return target;
}

function publicIdFromLocation() {
  const query = new URLSearchParams(location.search).get('id');
  if (query) return query;
  const matched = location.pathname.match(/^\/(?:public|p)\/([A-Za-z0-9_-]+)/);
  return matched ? matched[1] : null;
}

const id = publicIdFromLocation();
let sequence = 0;

function footer() {
  return node('footer', { class: 'pub-foot' }, '田渠管护核验台 · 合成演练资料 · 农户公开摘要');
}

function renderLoading() {
  root.dataset.publicReady = 'loading';
  root.replaceChildren(node('p', { class: 'pub-loading' }, '正在读取当前批准的公开摘要…'));
}

function renderMissing() {
  root.dataset.publicReady = 'missing';
  root.replaceChildren(node('article', { class: 'pub-card' },
    node('h1', {}, '缺少公开摘要链接编号'),
    node('p', { class: 'pub-summary' }, '请从本村公布的公开摘要链接重新打开。'),
    footer()));
}

function renderError(message) {
  root.dataset.publicReady = 'error';
  const retry = node('button', { type: 'button', class: 'pub-btn', id: 'public-retry' }, '重新读取');
  retry.addEventListener('click', load);
  root.replaceChildren(node('article', { class: 'pub-card' },
    node('div', { class: 'pub-alert', role: 'alert' },
      node('p', {}, '连接中断，公开摘要暂时无法读取。'),
      node('p', { class: 'pub-meta' }, message || '请检查网络后重试。'),
      retry), footer()));
}

function renderWithdrawn(view) {
  root.dataset.publicReady = 'withdrawn';
  root.dataset.publicId = view.id;
  root.dataset.publicStatus = 'withdrawn';
  root.dataset.publicVersion = String(view.version);
  root.replaceChildren(node('article', { class: 'pub-card pub-withdrawn', 'data-public-id': view.id,
    'data-public-status': 'withdrawn', 'data-public-version': String(view.version) },
    node('p', { class: 'pub-kicker' }, view.village + ' · ' + view.facility),
    node('h1', {}, '公开摘要已撤回'),
    node('p', { class: 'pub-summary' }, view.notice || '这条摘要已撤回，当前没有对外展示的公开内容。'),
    node('p', { class: 'pub-meta' }, view.withdrawnDay == null ? '' : '撤回办理于现场第 ' + view.withdrawnDay + ' 日'),
    footer()));
}

function renderApproved(view) {
  root.dataset.publicReady = 'approved';
  root.dataset.publicId = view.id;
  root.dataset.publicStatus = 'approved';
  root.dataset.publicVersion = String(view.version);
  root.replaceChildren(node('article', { class: 'pub-card', 'data-public-id': view.id,
    'data-public-status': 'approved', 'data-public-version': String(view.version), 'aria-labelledby': 'public-title' },
    node('p', { class: 'pub-kicker' }, view.village + ' · ' + view.facility + ' · 现场第 ' + view.day + ' 日巡查'),
    node('span', { class: 'pub-badge', 'data-conclusion': view.conclusion }, view.conclusionLabel),
    node('h1', { id: 'public-title' }, view.title),
    node('p', { class: 'pub-summary' }, view.summary),
    node('p', { class: 'pub-meta' }, '公开版本 v' + view.version + ' · 经村级经办岗位复核发布'),
    footer()));
}

async function load() {
  if (!id) { renderMissing(); return; }
  const current = ++sequence;
  try {
    const response = await fetch('/api/public?id=' + encodeURIComponent(id), {
      headers: { Accept: 'application/json' }, cache: 'no-store',
    });
    const view = await response.json().catch(() => null);
    if (current !== sequence) return;
    if (!response.ok || !view) {
      renderError(view && view.message ? view.message : '业务响应无法读取（' + response.status + '）。');
      return;
    }
    if (view.status === 'withdrawn') renderWithdrawn(view);
    else renderApproved(view);
  } catch (error) {
    if (current !== sequence) return;
    renderError(error instanceof TypeError ? '网络连接已断开，恢复后可重新读取。' : (error.message || '读取失败。'));
  }
}

// 断线恢复：浏览器回到在线、页面从往返缓存恢复或重新可见时，都重新取当前版本。
window.addEventListener('online', load);
window.addEventListener('pageshow', event => { if (event.persisted) load(); });
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible' && root.dataset.publicReady !== 'loading') load();
});

renderLoading();
load();
