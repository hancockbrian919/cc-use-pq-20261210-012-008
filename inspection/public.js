import { indexed, issues, holders } from './network.js';
import { count, member, memo, need } from '../repair/rules.js';

// 农户可见的公开结论只使用这一组受控措辞；经办原据（evidence/note/读数/照片说明）
// 永远不进入读者视图。
export const publicConclusions = {
  normal: '通水正常',
  repair: '设施检修中',
  restricted: '供水受限',
  anomaly: '异常处置中',
};

const TITLE_LIMIT = 40;
const SUMMARY_LIMIT = 200;

function threadId(state) {
  return 'P' + String(state.nextPublic ?? 1).padStart(3, '0');
}

function sourceEvent(state, seq) {
  const event = state.events.find(row => row.seq === seq && row.action === 'observe');
  need(event, 'source', '找不到该观察版次的巡查记录', 404);
  return event;
}

// 只有登记该观察的村级经办岗位可以复核、撤换或撤回它的公开摘要。
function authorizeHandler(raw, threadOrSource) {
  const actor = member(holders, raw.actor, '办理岗位');
  const sourceActor = threadOrSource.sourceActor ?? threadOrSource.actor;
  const reachId = threadOrSource.reach ?? threadOrSource.reachId;
  const village = indexed[reachId]?.village;
  need(actor.village && actor.village === village && raw.actor === sourceActor,
    'scope', '只有登记该观察的经办岗位可以办理这份公开摘要', 403);
}

function publicText(raw) {
  need(typeof raw.conclusion === 'string' && Object.hasOwn(publicConclusions, raw.conclusion),
    'conclusion', '请选择有效的公开结论', 422);
  return {
    conclusion: raw.conclusion,
    title: memo(raw.title, '公开标题', TITLE_LIMIT),
    summary: memo(raw.summary, '公开摘要', SUMMARY_LIMIT),
  };
}

function snapshotVersion(version) {
  return { n: version.n, kind: version.kind, seq: version.seq, day: version.day,
    actor: version.actor, conclusion: version.conclusion, conclusionLabel: publicConclusions[version.conclusion],
    title: version.title, summary: version.summary, note: version.note ?? '' };
}

// 发布：为一条具体观察建立稳定的公开链接与第 1 个公开版本。
// 同一条观察只允许一个公开线程；后续撤换/撤回都在原链接上办理，
// 新的观察必须走自己的发布判断，不会被旧线程的撤回影响。
export function publishPublic(state, raw) {
  state.publics ??= {};
  state.nextPublic ??= 1;
  const sourceSeq = count(raw.sourceSeq ?? raw.source, '观察版次', 1, state.revision);
  const source = sourceEvent(state, sourceSeq);
  authorizeHandler(raw, { actor: source.actor, reach: source.reach });
  const existing = Object.values(state.publics).find(thread => thread.sourceSeq === sourceSeq);
  need(!existing, 'public-exists', '该观察已有公开链接 ' + (existing?.id ?? '') + '，请在原链接上撤换或撤回', 409,
    { id: existing?.id });
  const text = publicText(raw);
  const id = threadId(state);
  state.nextPublic += 1;
  const seq = state.revision + 1;
  const version = { n: 1, kind: 'publish', seq, day: raw.day, actor: raw.actor, ...text, note: raw.note };
  state.publics[id] = {
    id, sourceSeq, reach: source.reach, village: indexed[source.reach].village,
    sourceActor: source.actor, status: 'approved', current: 1,
    createdAt: { day: raw.day, seq }, versions: [version], withdrawals: [], withdrawn: null,
  };
  return { id, public: id, link: '/public/' + id, version: 1, status: 'approved' };
}

// 撤换：在同一稳定链接下追加一个当前批准版本，旧版本保留在经办台账中但不再对外展示。
// 已撤回的线程也可以通过撤换重新公开；历次撤回记录保留在轨迹中。
export function revisePublic(state, raw) {
  state.publics ??= {};
  const thread = member(state.publics, raw.id, '公开摘要');
  authorizeHandler(raw, thread);
  const text = publicText(raw);
  const previous = thread.versions.at(-1);
  if (previous) previous.superseded = true;
  const n = thread.versions.length + 1;
  const version = { n, kind: 'revise', seq: state.revision + 1, day: raw.day,
    actor: raw.actor, ...text, note: raw.note };
  thread.versions.push(version);
  thread.current = n;
  thread.status = 'approved';
  return { id: thread.id, link: '/public/' + thread.id, version: n, status: 'approved' };
}

// 撤回：原链接仍可打开，但读者只能看到撤回说明，看不到任何历史公开内容或原件。
export function withdrawPublic(state, raw) {
  state.publics ??= {};
  const thread = member(state.publics, raw.id, '公开摘要');
  authorizeHandler(raw, thread);
  need(thread.status === 'approved', 'phase', '该公开摘要已经撤回', 409, { status: thread.status });
  const record = { seq: state.revision + 1, day: raw.day, actor: raw.actor,
    version: thread.current, reason: raw.note };
  thread.withdrawals ??= [];
  thread.withdrawals.push(record);
  thread.withdrawn = record;
  thread.status = 'withdrawn';
  return { id: thread.id, link: '/public/' + thread.id, version: thread.current, status: 'withdrawn' };
}

// 读者视图：白名单字段。任何现场依据、办理说明、读数、案卷号、来源版次都不会出现。
export function publicReader(state, id) {
  const thread = member(state.publics ?? {}, id, '公开摘要');
  const facility = indexed[thread.reach];
  const base = { id: thread.id, village: thread.village, facility: facility.name, kind: facility.kind };
  if (thread.status !== 'approved') {
    return {
      ...base, status: 'withdrawn', version: thread.current,
      notice: '这条巡查摘要已被经办岗位撤回，当前没有对外展示的公开内容。',
      withdrawnDay: thread.withdrawn ? thread.withdrawn.day : null,
    };
  }
  const version = thread.versions[thread.current - 1];
  return {
    ...base, status: 'approved', version: version.n,
    conclusion: version.conclusion, conclusionLabel: publicConclusions[version.conclusion],
    title: version.title, summary: version.summary, day: version.day,
    publishedVersion: version.n, updatedSeq: version.seq,
  };
}

// 已冻抽查册中引用该观察（或其关联受限案卷）的席位，供经办人指路原册核查入口。
export function frozenReferences(state, sourceSeq, caseId) {
  const refs = [];
  for (const book of Object.values(state.samples ?? {})) {
    for (const spot of book.sample) {
      const roles = [];
      if (spot.observed === sourceSeq) roles.push('observed');
      if (caseId && Array.isArray(spot.basis) && spot.basis.includes(caseId)) roles.push('basis-case');
      if (roles.length) {
        refs.push({ book: book.id, day: book.day, revision: book.revision, checksum: book.checksum,
          reach: spot.reach, name: spot.name, village: spot.village, roles, entry: '/audit?id=' + book.id });
      }
    }
  }
  return refs.sort((a, b) => a.book.localeCompare(b.book) || a.reach.localeCompare(b.reach));
}

function findingLabel(outcome) {
  if (outcome === 'clear') return '通水正常';
  if (outcome === 'restricted') return '供水受限';
  return issues[outcome]?.label ?? outcome;
}

// 经办岗位的复核台账：完整版本轨迹、采用材料指针、撤换/撤回时点和冻结依据去向。
// 这是有权岗位的工作台视图，不对外（读者只走 publicReader）。
export function publicReview(state, actor) {
  const who = member(holders, actor, '巡查岗位');
  need(who.village, 'scope', '请选择村级巡查岗位', 403);
  const threads = Object.values(state.publics ?? {})
    .filter(thread => thread.sourceActor === actor)
    .map(thread => {
      const source = sourceEvent(state, thread.sourceSeq);
      return {
        id: thread.id, link: '/public/' + thread.id, status: thread.status, current: thread.current,
        village: thread.village, reach: thread.reach, facility: indexed[thread.reach].name,
        source: { seq: source.seq, day: source.day, actor: source.actor, outcome: source.outcome,
          findingLabel: findingLabel(source.outcome), reading: source.measure ?? null,
          evidence: source.evidence ?? '', note: source.note ?? '', case: source.case ?? null },
        versions: thread.versions.map(snapshotVersion),
        withdrawals: (thread.withdrawals ?? []).map(record => ({ ...record })),
        withdrawn: thread.withdrawn ? { ...thread.withdrawn } : null,
        books: frozenReferences(state, thread.sourceSeq, source.case),
      };
    })
    .sort((a, b) => a.source.seq - b.source.seq);
  const sources = state.events
    .filter(event => event.action === 'observe' && event.actor === actor)
    .map(event => ({
      seq: event.seq, day: event.day, reach: event.reach, name: indexed[event.reach].name,
      outcome: event.outcome, findingLabel: findingLabel(event.outcome),
      evidence: event.evidence ?? '', case: event.case ?? null,
      publicId: Object.values(state.publics ?? {}).find(thread => thread.sourceSeq === event.seq)?.id ?? null,
    }))
    .sort((a, b) => b.seq - a.seq);
  return { revision: state.revision, day: state.day, actor, village: who.village, items: threads, sources };
}
