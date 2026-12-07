// @ts-check
/**
 * Pure client state vocabulary. Render code may read these fields, but every
 * transition that can produce an illegal combination is expressed here first.
 * The VM harness imports this module directly; keep it free of DOM and React.
 */

/**
 * @typedef {{ provider:string, model:string, reasoningEffort?:string }} ModelSelection
 * @typedef {'policy'|'classification'|'checklists'|'admins'} ReferenceViewKind
 * @typedef {'checklist'|'materials'} LibraryPickerMode
 * @typedef {{ target:string, name:string, library:File|null, sharedChecklistId:string, packages:File[], model:ModelSelection|null,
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
 *   libraryAvailable:boolean|null, libraryPicker:{ mode:LibraryPickerMode }|null, start:StartState }} AuditState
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
    start: { target: 'new', name: '', library: null, sharedChecklistId: '', packages: [], model: null, attempt: null, started: false, progress: '' },
  };
}

/** @param {AuditState} state @returns {StartState} */
export function defaultStart(state) {
  return { target: 'new', name: '', library: null, sharedChecklistId: '', packages: [], model: state.start.model || null, attempt: null, started: false, progress: '' };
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
    wordDirty: false, documentMeta: null, nativeSessionError: '', preview: null, libraryPicker: null, error: '', notice: '',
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
  };
}

/**
 * Any page/view switch closes task-scoped overlays and stale messages.
 * @param {Record<string, any>} patch
 */
export function navigatedPatch(patch) {
  return { ...patch, error: '', notice: '', preview: null, libraryPicker: null };
}

/** @param {StartState} start */
export function canStartAudit(start) {
  return Boolean(!start.started && !start.attempt && start.library && start.packages.length > 0);
}

/** @param {AuditState} state @param {Partial<StartState>} patch */
export function startPatch(state, patch) {
  return { start: { ...state.start, ...patch } };
}
