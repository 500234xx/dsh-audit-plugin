/** Read-only navigation projections. DSH remains the workspace/session authority. */
const text = value => typeof value === 'string' ? value.trim() : '';
const pathOf = value => text(value?.path || value?.workspacePath || value?.workspace || value?.projectRoot);
const workspaceIdOf = value => text(value?.workspaceId || value?.id);
const sessionIdOf = value => text(value?.sessionId || value?.id);
function pathKey(value) {
  const path = text(value).replace(/\\/g, '/').replace(/\/+$/, '');
  return /^(?:[a-z]:|\/\/)/i.test(path) ? path.toLowerCase() : path;
}
function rows(value) {
  if (Array.isArray(value)) return value;
  if (Array.isArray(value?.items)) return value.items;
  if (value?.byId) return Array.isArray(value.ids) ? value.ids.map(id => value.byId[id]).filter(Boolean) : Object.values(value.byId);
  return [];
}

export function getWorkspaceIdentity(workspace) {
  const id = workspaceIdOf(workspace), path = pathKey(pathOf(workspace));
  return id ? `workspace:${id}` : path ? `path:${path}` : null;
}

export function auditExecutionState(run, live, stopping = false) {
  const status = typeof run === 'string' ? run : run?.status;
  const records = typeof run === 'object' ? Number(run?.recordCount ?? run?.records?.length ?? 0) : 0;
  const queued = ['next-turn', 'next-step'].reduce((count, key) => count + (live?.pendingInbox?.[key]?.length || 0), 0);
  const waiting = Boolean(live?.awaitingFirstTurn || live?.pendingSubmissions?.length || queued);
  let label;
  if (live?.running === true) label = stopping ? '正在停止执行' : '审计中';
  else if (waiting) label = '等待执行';
  else if (status === 'completed') label = '已完成';
  else if (status === 'failed') label = '执行失败';
  else if (status === 'cancelled') label = '已结束';
  else if (status === 'paused') label = '已暂停 · 待继续';
  else if (status === 'preparing' && records > 0) label = '已有成果 · 待确认';
  else if (status === 'running' || records > 0) {
    label = live?.unavailable ? '原会话不可用 · 待继续' : live?.running === false ? '当前未执行 · 待继续' : status === 'running' ? '待确认执行状态' : '已有成果 · 待确认';
  } else label = '准备中';
  return {label: label + (queued ? ` · ${queued} 条待执行消息` : ''),waiting,canStop:live?.running === true,stopping:stopping && live?.running === true};
}

/** Current manuscript stays editable while the session is running or waiting. */
export function currentManuscriptReadOnly(run, live) {
  if (run?.status !== 'completed') return false;
  const execution = auditExecutionState(run, live);
  return !execution.waiting && live?.running !== true;
}

/** View selection is an address of an existing session, never a create request. */
export function sessionViewTarget(sessionId, view) {
  if (!text(sessionId)) throw new TypeError('An existing sessionId is required.');
  return {sessionId,view};
}

/**
 * Accept native arrays, {items}, or {ids,byId}. Returns projects in native order.
 * sessions and runs contain shallow projections with `nativeSession`/`run` references.
 * Run/session ordering is descending immutable createdAt (never updatedAt).
 * Workspace names are display only; identity uses native IDs or unique paths.
 */
export function buildAuditNavigation({workspaces = [], sessions = [], runs = [], liveBySession = {}} = {}) {
  const projects = [], byId = new Map(), byPath = new Map(), byKey = new Map(), membership = new Map();
  function add(project) { projects.push(project); byKey.set(project.key,project); return project; }
  for (const workspace of rows(workspaces)) {
    const key = getWorkspaceIdentity(workspace);
    if (!key || byKey.has(key)) continue;
    const path = pathOf(workspace), id = workspaceIdOf(workspace), nativeWorkspace = workspace.nativeWorkspace || workspace;
    const project = add({key,workspaceId:id || null,path,title:text(nativeWorkspace.name) || text(nativeWorkspace.title) || text(workspace.name) || text(workspace.title) || path.replace(/\\/g,'/').split('/').filter(Boolean).at(-1) || '未命名工作区',nativeWorkspace,sessions:[],runs:[]});
    if (id) byId.set(id,project);
    for (const sessionId of workspace.sessionIds || []) membership.set(sessionId,[...(membership.get(sessionId) || []),project]);
    const normalized = pathKey(path);
    if (normalized) byPath.set(normalized,[...(byPath.get(normalized) || []),project]);
  }
  const sessionRows = rows(sessions), sessionsById = new Map(sessionRows.map(session => [sessionIdOf(session),session]));
  function resolve(value, sessionId) {
    const session = sessionsById.get(sessionId), id = text(value?.workspaceId || value?.nativeWorkspace?.workspaceId || session?.workspaceId);
    if (id && byId.has(id)) return byId.get(id);
    const owners = membership.get(sessionId) || [];
    if (!id && owners.length === 1) return owners[0];
    // An explicit unknown ID must not silently adopt a different native workspace.
    const path = pathOf(value) || pathOf(session), matches = byPath.get(pathKey(path)) || [];
    if (!id && matches.length === 1) return matches[0];
    const key = id ? `workspace:${id}` : path ? `path:${pathKey(path)}` : `session:${sessionId}`;
    if (byKey.has(key)) return byKey.get(key);
    return add({key,workspaceId:id || null,path,title:path.replace(/\\/g,'/').split('/').filter(Boolean).at(-1) || '未关联工作区',nativeWorkspace:null,sessions:[],runs:[]});
  }
  for (const session of sessionRows) {
    const sessionId = sessionIdOf(session);
    if (!sessionId) continue;
    resolve(session,sessionId).sessions.push({...session,sessionId,nativeSession:session});
  }
  // Membership survives a catalog row being temporarily unavailable; its ID remains navigable.
  for (const [sessionId,owners] of membership) {
    for (const owner of owners) if (!owner.sessions.some(session => session.sessionId === sessionId)) owner.sessions.push({sessionId,nativeSession:sessionsById.get(sessionId) || null});
  }
  for (const run of rows(runs)) {
    const sessionId = sessionIdOf(run);
    if (!sessionId) continue;
    const project = resolve(run,sessionId);
    project.runs.push({...run,sessionId,run,execution:auditExecutionState(run,liveBySession[sessionId])});
    if (!project.sessions.some(session => session.sessionId === sessionId)) project.sessions.push({sessionId,createdAt:run.createdAt,nativeSession:sessionsById.get(sessionId) || null});
  }
  for (const project of projects) {
    const runDates = new Map(project.runs.map(run => [run.sessionId,run.createdAt]));
    const compare = (a,b) => String(b.createdAt || '').localeCompare(String(a.createdAt || '')) || a.sessionId.localeCompare(b.sessionId);
    project.runs.sort(compare);
    project.sessions.sort((a,b) => compare({...a,createdAt:runDates.get(a.sessionId) || a.createdAt},{...b,createdAt:runDates.get(b.sessionId) || b.createdAt}));
  }
  return projects.filter(project => project.sessions.length || project.runs.length);
}
