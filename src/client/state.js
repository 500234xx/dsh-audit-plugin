// @ts-check
/**
 * Pure client state vocabulary. Render code may read these fields, but every
 * transition that can produce an illegal combination is expressed here first.
 * The VM harness imports this module directly; keep it free of DOM and React.
 */

/**
 * @typedef {{ provider:string, model:string, reasoningEffort?:string }} ModelSelection
 * @typedef {'policy'|'classification'|'checklists'|'admins'} ReferenceViewKind
 * @typedef {'checklist'|'materials'|'supplement'} LibraryPickerMode
 * @typedef {File | { name:string, size:number, type?:string, libraryPath?:string, source?:'library' }} StagedAuditFile
 * @typedef {{ loading:boolean, error:string, data:any|null }} ChecklistPreviewState
 * @typedef {{ target:string, name:string, library:StagedAuditFile|null, sharedChecklistId:string, packages:StagedAuditFile[], model:ModelSelection|null,
 *   scopeMode:'all'|'subset', selectedSources:string[], scopeFilter:string, checklistPreview:ChecklistPreviewState|null,
 *   attempt:any|null, started:boolean, progress:string }} StartState
 * @typedef {{ page:'start'|'results'|'references', view:'review'|'word', wordKind:'record'|'workpaper',
 *   wordVersion:string, wordGeneration:number, sessionId:string|null, run:any|null, live:any|null,
 *   stoppingSession:string|null, checklists:any[], checklistWarnings:string[], wordDirty:boolean,
 *   wordLoading:boolean, documentMeta:any|null, list:any[], listWarnings:string[], loaded:boolean,
 *   result:any|null, busy:string, busyId:number, error:string, syncError:string, notice:string,
 *   warnings:string[], exported:any|null, preview:any|null, nativeSessionError:string,
 *   deleteTask:any|null, deleteError:string, confirmDialog:any|null, referenceKind:ReferenceViewKind,
 *   expandedProjects:Record<string,boolean>, referenceDirty:boolean, referenceBusy:boolean,
 *   singleWorkspace:boolean, sharedServiceEnabled:boolean, sharedBootstrap:any|null,
 *   libraryAvailable:boolean|null, libraryPicker:{ mode:LibraryPickerMode }|null,
 *   processFilter:'all'|'issue'|'insufficient'|'blocked'|'no_issue'|'pending', processQuery:string, processPage:number,
 *   supplementOpen:boolean, supplementFiles:StagedAuditFile[], supplementNote:string, start:StartState }} AuditState
 */

/** @returns {AuditState} */
export function createInitialState() {
  return {
    page: 'start', view: 'review', wordKind: 'record', wordVersion: '', wordGeneration: 0,
    sessionId: null, run: null, live: null, stoppingSession: null,
    checklists: [], checklistWarnings: [],
    wordDirty: false, wordLoading: false, documentMeta: null,
    list: [], listWarnings: [], loaded: false, result: null,
    busy: '', busyId: 0, error: '', syncError: '', notice: '', warnings: [], exported: null, preview: null,
    nativeSessionError: '', deleteTask: null, deleteError: '', confirmDialog: null,
    referenceKind: 'policy',
    expandedProjects: {}, referenceDirty: false, referenceBusy: false,
    singleWorkspace: false, sharedServiceEnabled: false, sharedBootstrap: null,
    libraryAvailable: null, libraryPicker: null,
    processFilter: 'all', processQuery: '', processPage: 0,
    supplementOpen: false, supplementFiles: [], supplementNote: '',
    start: {
      target: 'new', name: '', library: null, sharedChecklistId: '', packages: [], model: null,
      scopeMode: 'all', selectedSources: [], scopeFilter: '', checklistPreview: null,
      attempt: null, started: false, progress: '',
    },
  };
}

/** @param {AuditState} state @returns {StartState} */
export function defaultStart(state) {
  return {
    target: 'new', name: '', library: null, sharedChecklistId: '', packages: [], model: state.start.model || null,
    scopeMode: 'all', selectedSources: [], scopeFilter: '', checklistPreview: null,
    attempt: null, started: false, progress: '',
  };
}

/**
 * Reset for opening an existing task. Always carries a real session id; a task
 * view without one is not representable.
 * @param {string} sessionId
 * @param {{view:'review'|'word', wordKind:'record'|'workpaper', wordVersion?:string}} context
 */
export function taskOpenPatch(sessionId, context) {
  if (!sessionId) throw new TypeError('taskOpenPatch requires a session id');
  return {
    page: 'results', view: context.view, wordKind: context.wordKind, wordVersion: context.wordVersion || '',
    sessionId, run: null, live: null, result: null, checklists: [], checklistWarnings: [],
    wordDirty: false, documentMeta: null, nativeSessionError: '', preview: null, libraryPicker: null,
    processFilter: 'all', processQuery: '', processPage: 0, supplementOpen: false, supplementFiles: [], supplementNote: '',
    error: '', notice: '',
  };
}

/**
 * Leave the current task but keep the surrounding page (history/references).
 * @param {'start'|'results'|'references'} page
 */
export function clearTaskPatch(page) {
  return {
    page, sessionId: null, run: null, live: null, result: null, checklists: [], checklistWarnings: [],
    preview: null, libraryPicker: null, wordVersion: '', exported: null, warnings: [], nativeSessionError: '', wordDirty: false,
    processFilter: 'all', processQuery: '', processPage: 0, supplementOpen: false, supplementFiles: [], supplementNote: '',
  };
}

/**
 * Any page/view switch closes task-scoped overlays and stale messages.
 * @param {Record<string, any>} patch
 */
export function navigatedPatch(patch) {
  return { ...patch, error: '', notice: '', preview: null, libraryPicker: null, supplementOpen: false };
}

/** @param {StartState} start */
export function canStartAudit(start) {
  const scopeReady = start.scopeMode !== 'subset' || (Array.isArray(start.selectedSources) && start.selectedSources.length > 0);
  return Boolean(!start.started && !start.attempt && start.library && start.packages.length > 0 && scopeReady);
}

/** @param {AuditState} state @param {Partial<StartState>} patch */
export function startPatch(state, patch) {
  return { start: { ...state.start, ...patch } };
}

/**
 * Plain-HTTP & Chromium 88+ safe UUIDv4 generator.
 * `crypto.randomUUID()` is unavailable on non-HTTPS intranet origins and Chromium < 92.
 * @returns {string}
 */
export function safeRandomUuid() {
  const c = typeof globalThis !== 'undefined' ? globalThis.crypto : undefined;
  if (c && typeof c.randomUUID === 'function') {
    return c.randomUUID();
  }
  if (c && typeof c.getRandomValues === 'function') {
    const bytes = new Uint8Array(16);
    c.getRandomValues(bytes);
    bytes[6] = ((bytes[6] ?? 0) & 0x0f) | 0x40;
    bytes[8] = ((bytes[8] ?? 0) & 0x3f) | 0x80;
    let hex = '';
    for (let i = 0; i < 16; i += 1) {
      hex += (bytes[i] ?? 0).toString(16).padStart(2, '0');
    }
    return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
  }
  return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, ch => {
    const r = (Math.random() * 16) | 0;
    return (ch === 'x' ? r : (r & 0x3) | 0x8).toString(16);
  });
}

/**
 * Chromium 88+ safe deep clone (`structuredClone` requires Chromium 98+).
 * @template T
 * @param {T} value
 * @returns {T}
 */
export function safeClone(value) {
  if (value === null || value === undefined || typeof value !== 'object') return value;
  if (typeof globalThis.structuredClone === 'function') {
    return globalThis.structuredClone(value);
  }
  return JSON.parse(JSON.stringify(value));
}
