import { mount as mountWord } from './audit-word-editor.js';
import { createReferencePanel } from './references.js';
import { registerAuditEntry } from './audit-entry.js';
import { auditExecutionState, buildAuditNavigation } from './audit-navigation.js';
import { createAuditSidebar } from './audit-sidebar.js';
import { createAuditProcess } from './audit-process.js';
import { createEvidencePreview, EVIDENCE_PREVIEW_INJECT } from './evidence-preview.js';
import { createAuditTaskDelete } from './audit-task-delete.js';
import { createConfirmModal } from './confirm-modal.js';
import { createAuditTaskActions } from './audit-task-actions.js';
import { createInitialState, defaultStart, taskOpenPatch, clearTaskPatch, navigatedPatch, canStartAudit, startPatch, safeRandomUuid, safeClone } from './state.js';
import { describeError, sessionFailure, displayError, deleteFailure, isHtmlPayload, formatCleanHttpMessage, readSafeJsonResponse } from './errors.js';
import { hostApiUrl, demoProjectApiUrl, libraryApiUrl, sharedApiUrl, sharedApiCandidates, rememberSharedApiBase, isWebSubpathMode, webUsername, platformRestartUrl } from './urls.js';
import { createLibraryPickerModal, fetchLibraryFile, formatBytes, mergeStagedFiles, MATERIALS_EXTENSIONS } from './library-picker.js';
import { workspaceDisplayTitle } from '@deepseek-ai/dsh-api-workspace-controller/default-workspace';
import './audit-ui.css';
/** One audit page. DSH owns native workspaces, sessions, uploads, execution and original previews. */
window.__ModuleLoader__.load({
  id: '@dsh-audit/desktop-plugin',
  factory: require => {
    const React = require('react');
    const { createPortal } = require('react-dom');
    const ui = require('@deepseek-ai/dsh-client-ui-primitives');
    const { Modal } = ui;
    const h = React.createElement;
    const PANEL = 'audit-desktop';
    let ctx, modelCatalog=null, modelLoading=false, modelError='', environmentLoaded=false;
    // Native models expose instance methods; preserve their receiver in React callbacks.
    const subscribeWorkspaces = callback => ctx.workspaces.list.subscribe(callback);
    const workspaceSnapshot = () => ctx.workspaces.list.getSnapshot();
    const subscribeSessions = callback => ctx.sessions.list.subscribe(callback);
    const sessionSnapshot = () => ctx.sessions.list.getSnapshot();
    let state = createInitialState();
    let word, retained, stopEvents, referenceGuard, evidencePreview, panelContainer, panelParking, confirmResolver=null;
    const viewContexts=new Map();
    const AuditTaskDelete=createAuditTaskDelete(React,{Modal});
    const ConfirmModal=createConfirmModal(React,{Modal});
    const AuditTaskActions=createAuditTaskActions(React,ui);
    const LibraryPickerModal=createLibraryPickerModal(React,{Modal,ui,libraryApiUrl,hostApiUrl,fetchFn:fetch,getLocation:()=>location});
    const stripArchiveExtension=value=>String(value||'').replace(/\.(?:tar\.gz|tgz|zip|rar|7z|pdf|ofd|docx?|xlsx?)$/i,'').trim();
    function settleConfirm(value){
      const resolve=confirmResolver;
      confirmResolver=null;
      if(state.confirmDialog)commit({confirmDialog:null});
      if(resolve)resolve(Boolean(value));
    }
    function confirmModal(dialog){
      if(confirmResolver)settleConfirm(false);
      return new Promise(resolve=>{
        confirmResolver=resolve;
        commit({confirmDialog:dialog});
      });
    }
    function requestTaskDeletion(run){
      if(state.busy||state.referenceBusy)return;
      if(!run.createdAt){commit({error:'缺少任务开始时间，暂不能删除；请重新读取任务。'});return;}
      const project=buildAuditNavigation({workspaces:workspaceSnapshot(),sessions:sessionSnapshot(),runs:state.list}).find(project=>project.runs.some(row=>row.sessionId===run.sessionId));
      commit({deleteTask:{sessionId:run.sessionId,createdAt:run.createdAt,title:run.projectName||project?.title||'本次审计'},deleteError:''});
    }
    async function deleteTask(){
      const task=state.deleteTask;
      const selected=task?.sessionId===state.sessionId;
      if(!task||state.busy||(selected&&state.page==='results'&&referenceState().busy))return;
      const busy=beginBusy('正在删除审计任务');
      commit({deleteError:''});
      try{
        const deleted=await api('deleteRun',{sessionId:task.sessionId,createdAt:task.createdAt});
        if(deleted.deleted!==true)throw new Error('删除未完成，请重新核对任务状态。');
        if(/^#audit-desktop(?:\?|$)/.test(location.hash)){
          const route=new URLSearchParams(location.hash.split('?')[1]||'');
          if(route.get('session')===task.sessionId){route.delete('session');const qs=route.toString();window.history.replaceState(null,'','#audit-desktop'+(qs?'?'+qs:''));}
        }
        if(selected)clearHistorySelection(state.page);
        viewContexts.delete(task.sessionId);
        commit({deleteTask:null,deleteError:'',list:state.list.filter(run=>run.sessionId!==task.sessionId),...(state.start.attempt?.sessionId===task.sessionId?{start:startDefaults()}:{}),
          notice:deleted.archived===false
            ? deleted.sessionPresent===true?'审计任务已删除；关联对话记录仍存在，但未能归档。':'审计任务已删除；原对话记录已不存在。'
            :'审计任务已删除；关联对话记录已归档。'});
        await refresh();
        // Native archiving can reset the main panel when its active conversation is removed.
        ctx.layout.selectPanel(PANEL);
      }catch(error){
        if(error.code==='RUN_NOT_FOUND'){
          commit({deleteTask:null,deleteError:'',list:state.list.filter(run=>run.sessionId!==task.sessionId),notice:'该审计任务已不存在，已刷新审计历史。'});
          await refresh();ctx.layout.selectPanel(PANEL);return;
        }
        commit({deleteError:deleteFailure(error)});
      }
      finally{endBusy(busy);}
    }
    function rememberView(){if(state.sessionId)viewContexts.set(state.sessionId,{view:state.view,wordKind:state.wordKind,wordVersion:state.wordVersion||''});}
    function updateAuditRoute(sessionId){
      if(!/^#audit-desktop(?:\?|$)/.test(location.hash))return;
      const route=new URLSearchParams(location.hash.split('?')[1]||'');
      if(sessionId)route.set('session',sessionId);else route.delete('session');
      const qs=route.toString();
      window.history.replaceState(null,'','#audit-desktop'+(qs?'?'+qs:''));
    }
    const startDefaults=()=>defaultStart(state);
    // Editing a field is a new attempt; a previous action error must not survive it.
    function updateStart(patch){commit({...startPatch(state,patch),error:''});}
    const canReviseStart=attempt=>!attempt||!(attempt.workspacePath||attempt.workspaceId||attempt.prepared||attempt.sent||attempt.files.some(file=>file.receiptId||file.attachmentId||file.importedPath));
    const modelKey=selection=>selection?JSON.stringify([selection.provider,selection.model]):'';
    const isVisionModelChoice=choice=>Boolean(choice&&(choice.id==='dsh-vl'||/(?:^|[\s·(（])dsh-vl(?:$|[\s)）])|多模态视觉池|视觉理解池/i.test(`${choice.id||''} ${choice.name||''}`)));
    const formatModelChoiceLabel=(choice,inWeb=isWebSubpathMode(location))=>{
      const rawName=String(choice?.name||choice?.id||'').trim();
      if(!inWeb)return rawName;
      if(choice?.id==='dsh-default')return '思考模式';
      if(choice?.id==='dsh-fast')return '极速模式';
      return rawName.replace(/\s*[（(][A-Za-z0-9._:-]+[)）]\s*$/,'').trim()||rawName;
    };
    const selectableGroups=()=>(modelCatalog?.groups||[])
      .map(group=>({...group,models:(group.models||[]).filter(choice=>!isVisionModelChoice(choice))}))
      .filter(group=>group.models.length>0);
    const catalogModel=selection=>selectableGroups().find(group=>group.id===selection?.provider)?.models.find(model=>model.id===selection?.model);
    const catalogChoices=()=>selectableGroups().flatMap(group=>group.models.map(choice=>({provider:group.id,groupName:group.name,choice})));
    const buildModelSelection=entry=>{
      const selected={provider:entry.provider,model:entry.choice.id};
      if(entry.choice.reasoning?.defaultEffort)selected.reasoningEffort=entry.choice.reasoning.defaultEffort;
      return selected;
    };
    async function loadModels(){
      if(modelLoading)return;
      modelLoading=true;modelError='';commit({});
      try{
        modelCatalog=remoteValue(await ctx.remote.session.modelCatalog());
        if(!state.start.model){
          const choices=catalogChoices();
          const preferredThinking=choices.find(entry=>entry.choice.id==='dsh-default');
          if(preferredThinking){
            updateStart({model:buildModelSelection(preferredThinking)});
          }else if(modelCatalog.default&&catalogModel(modelCatalog.default)){
            updateStart({model:clone(modelCatalog.default)});
          }else if(choices.length>0){
            updateStart({model:buildModelSelection(choices[0])});
          }
        }
      }catch(error){modelError='模型列表读取失败：'+describe(error);}
      finally{
        modelLoading=false;commit({});
      }
    }
    async function recoverStart(force=false){
      const {launch}=await api({action:'launchRecover'});
      if(!launch||launch.sent||(state.start.attempt&&!force))return;
      const progress=launch.sessionAvailable===false
        ? '原对话记录已不存在；继续后将创建新的对话记录，请重新选择原附件。'
        : launch.missingFiles.length?'请补选未提交的原附件，继续使用原任务。':'原任务准备状态已恢复；可继续上传并开始。';
      // A manual retry must not discard files the user has already reselected.
      const browserFiles=force?state.start.attempt?.browserFiles||[]:[];
      updateStart({target:launch.target,name:launch.title,model:launch.model||state.start.model,attempt:{...launch,browserFiles},started:true,progress});
    }
    function abandonStart(){return leaveWith(async()=>{
      const current=state.start.attempt;if(!current)return;
      const confirmed=await confirmModal({
        title:'放弃本次准备？',
        message:'放弃本次尚未提交的准备？原会话、附件和项目资料保留。',
        confirmLabel:'放弃准备',
        danger:true,
      });
      if(!confirmed)return;
      return action('放弃准备',async()=>{
        const {launch}=await api({action:'launchRecover'});
        if(!launch||launch.requestId!==current.requestId)throw new Error('准备状态已变更，请重新核对。');
        if(launch.sent)throw new Error('任务已提交，请从审计历史继续原任务。');
        await api('launchAbandon',{requestId:launch.requestId,revision:launch.revision});
        commit({start:startDefaults(),notice:'准备已放弃；原会话和附件保留，可重新选择项目。'});
      });
    });}
    function nativeExecution(sessionId, catalog) {
      if (sessionId === state.sessionId && state.live) return state.live;
      const row = catalog?.byId?.[sessionId];
      // Only ids asserts Host catalog membership; byId also contains retained subagent fallbacks.
      if (row && (row.running === true || catalog.ids.includes(sessionId))) return { running: row.running, pendingInbox: row.projectionValues?.inbox ?? catalog.projectionsBySession?.[sessionId]?.values?.inbox };
      return catalog?.phase === 'ready' && !row ? { unavailable: true } : undefined;
    }
    const listeners = new Set();
    const subscribe = callback => { listeners.add(callback); return () => listeners.delete(callback); };
    const snapshot = () => state;
    const commit = patch => { state = { ...state, ...patch }; listeners.forEach(callback => callback()); };
    let requestNumber = 0;
    let lifetime = new AbortController();
    let busySerial = 0;
    const clone = safeClone;
    const describe = describeError;
    function beginBusy(label){const id=++busySerial;commit({busy:label,busyId:id});return id;}
    function endBusy(id){if(state.busyId===id)commit({busy:'',busyId:0});}
    function fileName(path) {
      const normalized = String(path || '').replace(/\\/g, '/');
      const input = state.run?.inputs.find(input => input.path.replace(/\\/g, '/') === normalized);
      const parts = normalized.split('/').filter(Boolean);
      return input?.name || parts[parts.length - 1] || '未命名文件';
    }
    async function api(action, payload, signal) {
      const url = hostApiUrl('data', location);
      const response = await fetch(payload === undefined ? url + '?' + new URLSearchParams(action) : url, {
        method: payload === undefined ? 'GET' : 'POST',
        credentials: 'same-origin',
        ...(payload === undefined ? {} : { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ action, ...payload }) }),
        signal,
      });
      const parsed = await readSafeJsonResponse(response, '读取失败');
      if (!parsed.ok || parsed.data?.error) {
        const error = new Error(parsed.message);
        error.code = parsed.code;
        error.status = parsed.status;
        throw error;
      }
      return parsed.data;
    }
    function isSharedGatewayRouteMiss(parsed) {
      if (parsed.isHtml) return true;
      if (parsed.status === 401 || parsed.status === 502 || parsed.status === 503 || parsed.status === 504) return true;
      if (parsed.status === 404) {
        if (!parsed.data) return true;
        const msg = String(parsed.data.detail || parsed.data.error?.message || parsed.data.error || '').trim();
        return !msg || msg === 'Not Found' || msg === 'not enabled' || msg.includes('未注册') || msg.includes('未在能力目录上架');
      }
      return false;
    }
    function scoreSharedFailure(entry) {
      if (!entry) return 0;
      if (entry.networkError) return 5;
      if (!entry.isHtml && entry.status === 403) return 50;
      if (entry.status === 401) return 40;
      if (!entry.isHtml && (entry.status === 502 || entry.status === 503 || entry.status === 504)) return 30;
      if (entry.status === 502 || entry.status === 503 || entry.status === 504) return 20;
      if (!entry.isHtml && entry.status === 404) return 15;
      return 10;
    }
    async function sharedRequest(subpath, options = {}) {
      const method = options.method || 'GET';
      const rawBody = options.body;
      const isBinary = rawBody instanceof Uint8Array || (typeof ArrayBuffer !== 'undefined' && rawBody instanceof ArrayBuffer);
      const headers = {
        'X-DSH-Source': 'browser',
        ...(options.raw ? {} : { Accept: 'application/json' }),
        ...(rawBody !== undefined && !isBinary ? { 'Content-Type': 'application/json' } : {}),
        ...(options.headers || {}),
      };
      const reqSignal = options.signal ?? lifetime.signal;
      const candidates = sharedApiCandidates(subpath);
      let bestFailure = null;
      const recordFailure = entry => {
        if (scoreSharedFailure(entry) > scoreSharedFailure(bestFailure)) bestFailure = entry;
      };
      for (const url of candidates) {
        let response;
        try {
          response = await fetch(url, {
            method,
            credentials: 'same-origin',
            headers,
            ...(rawBody === undefined ? {} : { body: isBinary ? rawBody : JSON.stringify(rawBody) }),
            signal: reqSignal,
          });
        } catch (cause) {
          if (reqSignal?.aborted || cause?.name === 'AbortError') throw cause;
          recordFailure({ networkError: cause, status: 0, isHtml: false });
          continue;
        }
        if (options.raw) {
          const mediaType = response.headers.get('content-type') || '';
          if (response.ok && !isHtmlPayload(mediaType, '')) {
            const bytes = new Uint8Array(await response.arrayBuffer());
            if (!(bytes.length > 0 && bytes[0] === 0x3c && isHtmlPayload('', String.fromCharCode(...bytes.subarray(0, Math.min(bytes.length, 64)))))) {
              rememberSharedApiBase(url);
              return { bytes, mediaType, url };
            }
            recordFailure({ status: 502, isHtml: true, message: formatCleanHttpMessage(502, '', '公共素材读取失败') });
            continue;
          }
          const parsedRawErr = await readSafeJsonResponse(response, '公共素材读取失败');
          if (isSharedGatewayRouteMiss(parsedRawErr)) {
            recordFailure(parsedRawErr);
            continue;
          }
          rememberSharedApiBase(url);
          const error = new Error(parsedRawErr.message);
          error.code = parsedRawErr.code;
          error.status = parsedRawErr.status;
          throw error;
        }
        const parsed = await readSafeJsonResponse(response, '公共服务请求失败');
        if (!parsed.ok && isSharedGatewayRouteMiss(parsed)) {
          recordFailure(parsed);
          continue;
        }
        rememberSharedApiBase(url);
        const value = parsed.data;
        if (!parsed.ok || value?.error || (typeof value?.detail === 'string' && !response.ok)) {
          const error = new Error(parsed.message);
          error.code = parsed.code;
          error.status = parsed.status;
          throw error;
        }
        return value;
      }
      if (bestFailure && !bestFailure.networkError) {
        const error = new Error(bestFailure.message || formatCleanHttpMessage(bestFailure.status, '', '公共服务请求失败'));
        error.code = bestFailure.code;
        error.status = bestFailure.status;
        throw error;
      }
      const netErr = new Error(formatCleanHttpMessage(502, '', '公共服务连接失败'));
      netErr.status = 502;
      throw netErr;
    }
    async function refreshSharedBootstrap(required = state.sharedServiceEnabled) {
      try {
        const bootstrap = await sharedRequest('bootstrap');
        commit({
          sharedBootstrap: bootstrap,
          ...(state.syncError.startsWith('公共审计素材同步失败') ? { syncError: '' } : {}),
        });
      } catch (error) {
        if (!required && error?.status === 404) return;
        commit({
          sharedBootstrap: null,
          syncError: '公共审计素材同步失败，参考库已保持只读：' + describe(error),
        });
      }
    }
    async function probePersonalLibrary() {
      if (!isWebSubpathMode(location)) {
        commit({ libraryAvailable: false });
        return false;
      }
      try {
        const response = await fetch(libraryApiUrl('tree', location), {
          method: 'GET',
          credentials: 'same-origin',
          signal: lifetime.signal,
        });
        const ok = Boolean(response.ok);
        commit({ libraryAvailable: ok });
        return ok;
      } catch {
        commit({ libraryAvailable: false });
        return false;
      }
    }
    async function loadWebEnvironment() {
      environmentLoaded = true;
      let sharedEnabled = false;
      try {
        const env = await api({ action: 'environment' });
        sharedEnabled = Boolean(env.sharedServiceEnabled);
        commit({ singleWorkspace: Boolean(env.singleWorkspace), sharedServiceEnabled: sharedEnabled });
      } catch (error) {
        if (error?.code !== 'UNKNOWN_ACTION') commit({ syncError: '工作台环境信息读取失败：' + describe(error) });
      }
      await Promise.all([
        refreshSharedBootstrap(sharedEnabled),
        probePersonalLibrary(),
      ]);
    }
    async function referenceApi(action, payload, signal) {
      if (state.sharedServiceEnabled && !state.sharedBootstrap) {
        throw new Error('公共参考库同步失败，当前已保持只读保护；请点击顶部「重新同步」或联系管理员检查服务状态。');
      }
      if (!state.sharedBootstrap) return api(action, payload, signal);
      if (typeof action === 'object' && action !== null) {
        if (action.action === 'references') {
          const query = new URLSearchParams({ kind: action.kind, q: action.q || '', offset: String(action.offset || 0), limit: String(action.limit || 12) });
          return sharedRequest('references?' + query, { signal });
        }
        if (action.action === 'referenceExport') {
          return sharedRequest('references/export?' + new URLSearchParams({ kind: action.kind }), { signal });
        }
      }
      if (action === 'referenceImport') return sharedRequest('references/import', { method: 'POST', body: payload, signal });
      if (action === 'referenceUpsert') return sharedRequest('references/upsert', { method: 'POST', body: payload, signal });
      if (action === 'referenceRemove') return sharedRequest('references/remove', { method: 'POST', body: payload, signal });
      return api(action, payload, signal);
    }
    async function refresh() {
      try {
        const value = await api({ action: 'list' });
        commit({
          list: value.items,
          listWarnings: value.warnings || [],
          loaded: true,
          ...(state.syncError && !state.syncError.startsWith('公共审计素材同步失败') ? { syncError: '' } : {}),
        });
        if (isWebSubpathMode(location)) {
          if (!environmentLoaded) void loadWebEnvironment();
          else if (state.sharedServiceEnabled && !state.sharedBootstrap) void refreshSharedBootstrap(true);
        }
        return true;
      } catch (error) {
        // Background synchronization owns its own channel; it must never replace
        // a foreground action error the user is currently reading.
        commit({ syncError: '审计历史刷新失败：' + describe(error), loaded: true });
        return false;
      }
    }
    async function open(sessionId, force = false, selectPanel = true) {
      if (state.busy) {
        // Do not leave the URL pointing at a task the UI silently refused to open.
        if (selectPanel) updateAuditRoute(state.sessionId);
        commit({ notice: '当前操作尚未完成，已保留原来的审计任务。' });
        return;
      }
      if(sessionId===state.sessionId&&state.result){commit({page:'results'});if(selectPanel){ctx.layout.selectPanel(PANEL);updateAuditRoute(sessionId);}return;}
      if (!force) {
        if (referenceState().busy) return;
        if (isLeaveDirty() && !(await confirmDirtyLeave())) return;
      }
      rememberView();
      const context=viewContexts.get(sessionId)||{view:'review',wordKind:'record',wordVersion:''};
      if(selectPanel)updateAuditRoute(sessionId);
      commit(taskOpenPatch(sessionId, context));
      const ticket = ++requestNumber;
      const busy = beginBusy('读取中');
      try {
        await retainSession(sessionId).catch(error=>commit({nativeSessionError:sessionFailure(error)}));
        const run = await api({action:'session',session:sessionId,recover:'1'}).catch(error=>{
          if(['NOT_FOUND','RUN_NOT_FOUND','SESSION_UNAVAILABLE'].includes(error.code)){
            if(error.code==='SESSION_UNAVAILABLE')commit({nativeSessionError:sessionFailure(error)});
            return {run:null};
          }
          throw error;
        });
        const value = await api({ action: 'get', session: sessionId }).catch(error=>{if(error.code==='NOT_FOUND')return {result:null,warnings:[]};throw error;});
        if (ticket !== requestNumber) return;
        if(!run.run&&!value.result){
          clearHistorySelection('results', isWebSubpathMode(location) ? '该审计任务在当前工作台已不存在，可能已被删除或清理。' : '该审计任务在本机已不存在，可能已被删除或清理。');
          await refresh();
          return;
        }
        commit({ result: value.result,run:run.run,checklists:run.checklists||[],checklistWarnings:run.checklistWarnings||[],warnings: value.warnings, exported: null, preview: null });
      } catch (error) { if (ticket === requestNumber) commit({ error: displayError(error) }); }
      finally { if (ticket === requestNumber) endBusy(busy); }
    }
    function referenceState(){return referenceGuard?.getState()||{busy:false};}
    function isLeaveDirty(){return Boolean(state.wordDirty||referenceState().dirty);}
    function confirmDirtyLeave(){
      return confirmModal({
        title:'放弃未保存的修改？',
        message:'当前有未保存修改，放弃修改并离开？',
        confirmLabel:'放弃并离开',
        danger:true,
      });
    }
    async function leaveWith(operation){
      if(state.busy||referenceState().busy)return;
      if(isLeaveDirty()&&!(await confirmDirtyLeave()))return;
      if(referenceState().dirty&&referenceGuard?.discard()===false)return;
      rememberView();
      // Restore the saved DOCX even if the native destination refuses to open.
      commit({wordDirty:false,...(state.wordDirty?{wordGeneration:state.wordGeneration+1}:{})});
      return operation();
    }
    function navigate(patch){
      if(state.busy)return;
      if(Object.entries(patch).every(([key,value])=>state[key]===value)){ctx.layout.selectPanel(PANEL);commit({error:'',notice:''});return;}
      return leaveWith(()=>{ctx.layout.selectPanel(PANEL);if(patch.page==='results'&&patch.sessionId===null)clearHistorySelection();commit(navigatedPatch(patch));});
    }
    function archived(sessionId){return workspaceSnapshot().archivedSessionIds?.includes(sessionId);}
    function openAuditTask(sessionId){return leaveWith(async()=>{await open(sessionId,true);});}
    async function loadDemoProject(){
      if(state.busy||referenceState().busy)return;
      if(isLeaveDirty()&&!(await confirmDirtyLeave()))return;
      let targetSessionId='',createdNew=false,projectName='';
      const busy=beginBusy('正在加载示范审计样例项目…');
      commit({error:'',notice:''});
      try{
        const response=await fetch(demoProjectApiUrl(location),{
          method:'POST',
          credentials:'same-origin',
          headers:{'Content-Type':'application/json'},
          body:'{}',
          signal:lifetime.signal,
        });
        const parsed=await readSafeJsonResponse(response,'加载示范审计样例失败');
        if(!parsed.ok||parsed.data?.error){
          const err=new Error(parsed.message);
          err.code=parsed.code;
          err.status=parsed.status;
          throw err;
        }
        const seeded=parsed.data;
        targetSessionId=seeded.sessionId;
        createdNew=Boolean(seeded.created);
        projectName=seeded.projectName||'示范审计样例项目';
        if(seeded.workspacePath&&ctx?.remote?.workspace?.create&&ctx?.remote?.session?.create){
          try{
            const wsRes=await ctx.remote.workspace.create({path:seeded.workspacePath});
            const wsId=wsRes?.ok?wsRes.value?.workspace?.workspaceId:undefined;
            if(wsId&&!sessionSnapshot()?.byId?.[targetSessionId]){
              await ctx.remote.session.create({sessionId:targetSessionId,workspaceId:wsId,agentPreset:'audit-desktop'});
            }
          }catch{}
        }
        await refresh();
      }catch(error){
        commit({error:displayError(error)});
        return;
      }finally{
        endBusy(busy);
      }
      if(targetSessionId){
        await open(targetSessionId,true);
        commit({notice:createdNew?`已生成并打开示范样例：${projectName}`:`已打开示范样例：${projectName}`});
      }
    }
    function openAuditChat(sessionId){return leaveWith(async()=>{
      try { if(archived(sessionId))await ctx.workspaces.unarchiveSession(sessionId);await ctx.uiWorkspace.openSession(sessionId); }
      catch(error){
        ctx.layout.selectPanel(PANEL);
        const text=describe(error);
        commit({error:/unknown session|not found|不存在/i.test(text)?'原对话记录已不存在，无法打开；仍可查看审计成果。':'审计对话暂时无法打开：'+text});
      }
    });}
    function remoteValue(value){if(!value.ok){const error=new Error(value.error?.message||'DSH操作失败');error.code=value.error?.code;throw error;}return value.value;}
    async function retainSession(sessionId){
      stopEvents?.();retained?.release();
      const reference=ctx.sessions.retain(sessionId,{source:'controllerOperation',signal:lifetime.signal});retained=reference;
      const binding=await reference.ready;
      if(retained!==reference)return;
      const inbox=binding.session.projections?.faceOf('inbox');
      const update=()=>{if(retained===reference&&state.sessionId===sessionId){const live={...binding.session.getSnapshot(),pendingInbox:inbox?.getSnapshot()};commit({live,...(!live.running?{stoppingSession:null}:{})});}};
      const stopNative=binding.eventSource.subscribe(update),stopSession=binding.session.subscribe?.(update),stopInbox=inbox?.subscribe(update);
      stopEvents=()=>{stopNative();stopSession?.();stopInbox?.();};update();
    }
    async function pollSelected(){
      const session=state.sessionId,ticket=requestNumber;if(!session)return;
      const [run,result]=await Promise.allSettled([api({action:'session',session}),api({action:'get',session})]);
      if(session!==state.sessionId||ticket!==requestNumber)return;
      if(run.status==='fulfilled')commit({run:run.value.run,checklists:run.value.checklists||[],checklistWarnings:run.value.checklistWarnings||[]});else if(!['NOT_FOUND','RUN_NOT_FOUND'].includes(run.reason.code))throw run.reason;
      if(result.status==='fulfilled'&&result.value.result.revision!==state.result?.revision)commit({result:result.value.result,warnings:result.value.warnings||[]});
      else if(result.status==='rejected'&&result.reason.code!=='NOT_FOUND')throw result.reason;
    }
    async function action(name, task) {
      if (state.busy) return;
      const busy = beginBusy(name);
      commit({ error: '', notice: '' });
      try { await task(); }
      catch (error) { commit({ error: displayError(error) }); }
      finally { endBusy(busy); }
    }
    function clearHistorySelection(page='results',notice=''){
      rememberView();requestNumber++;stopEvents?.();stopEvents=null;retained?.release();retained=null;
      updateAuditRoute(null);
      commit({...clearTaskPatch(page),...(notice?{notice}:{})});
      ctx.layout.selectPanel(PANEL);
    }
    function exportDocuments() {
      if (!state.result) return;
      if (!state.result.records.length) { commit({ notice: '正在等待首份审计记录，生成后即可编辑和导出Word。' }); return; }
      return action('正在导出Word', async () => {
        if(state.wordVersion){commit({notice:exportNotice(await download(state.wordKind,state.wordVersion))});return;}
        if(word?.dirty)await word.save();
        const result = state.result;
        const value = await api('export', { sessionId: result.sessionId, revision: result.revision });
        commit({ exported: { sessionId: result.sessionId, revision: result.revision, directory: value.directory }, warnings: value.warnings });
        commit({notice:exportNotice(await download(state.wordKind))});
        await refresh();
      });
    }
    const exportNotice=value=>value.status==='saved'?'Word已导出到：'+value.path:value.status==='cancelled'?'已取消导出。':'已提交Word下载，请查看下载列表。';
    function saveFile(blob,name,url=hostApiUrl('data',location)){
      return ctx.fileActions.save({url,name,mediaType:blob.type,read:async signal=>{signal.throwIfAborted();return blob;}},'download');
    }
    async function download(kind,version) {
      if (!state.exported && !version) return;
      {
        const url=hostApiUrl('download',location) + '?' + new URLSearchParams({ session: state.sessionId, kind,...(version?{version}:{}) });
        const response = await fetch(url,{credentials:'same-origin',signal:lifetime.signal});
        if (!response.ok || isHtmlPayload(response.headers?.get?.('content-type') || '', '')) {
          const parsed = await readSafeJsonResponse(response, '文件读取失败');
          throw new Error(parsed.message);
        }
        const name=version?'历史-'+(kind==='record'?'审计记录.docx':'审计底稿.docx'):kind === 'record' ? '审计记录.docx' : '审计底稿.docx';
        return saveFile(await response.blob(),name,url);
      }
    }
    async function createWordVersion(){
      if(state.busy)return;
      const confirmed=await confirmModal({
        title:'按最新事项记录生成新稿？',
        message:'当前 Word 将保留为历史文稿，未保存的修改会先保存。',
        confirmLabel:'生成新版Word',
      });
      if(!confirmed)return;
      return action('正在生成新版Word',async()=>{
        if(word?.dirty)await word.save();
        const meta=state.documentMeta;
        await api('createWordVersion',{sessionId:state.sessionId,revision:state.result.revision,kind:state.wordKind,digest:meta.digest});
        commit({wordVersion:'',wordGeneration:state.wordGeneration+1,notice:'新版Word已生成，原稿可在历史文稿中查看和导出。'});
      });
    }
    function Button({ children, primary, onClick, disabled, title, icon: Icon }) {
      return h('button', {type:'button', className:primary ? 'ad-btn ad-primary' : 'ad-btn',
        onClick, disabled:disabled || Boolean(state.busy), title}, Icon ? h(Icon,{size:16}) : null, children);
    }
    function FilePicker({ label, inputLabel=label, chooseLabel='从本地选择', artwork, accept, multiple = false, files, hint, status, disabled, onFiles, onOpenLibrary, libraryDisabled=false, libraryTooltip='', onRemoveFile }) {
      const input=React.useRef(null);
      const names = files.map(file => file.name);
      const summaryText = names.length
        ? (onRemoveFile ? `已选 ${names.length} 份（${formatBytes(files.reduce((sum, f) => sum + (f.size || 0), 0))}）` : names.join('、'))
        : hint;
      return h('div', {className:'ad-file-picker',role:'group','aria-label':label,'data-selected':Boolean(files.length) || undefined,
        'aria-disabled':disabled, title:names.length ? names.join('\n') : undefined},
        h('input', {ref:input,type:'file',accept,multiple,disabled,hidden:true,tabIndex:-1,'aria-label':inputLabel,
          onChange:event=>{const selected=Array.from(event.target.files||[]);event.target.value='';if(selected.length)onFiles(selected);}}),
        h('span', {className:'ad-picker-art'}, artwork),
        h('span', {className:'ad-picker-copy'}, h('strong',null,label),
          h('small',null,summaryText),status?h('small',null,status):null),
        onOpenLibrary
          ? h('div',{className:'ad-picker-buttons'},
            h('button',{type:'button',className:'ad-btn',disabled,'aria-label':inputLabel+'，'+chooseLabel,onClick:()=>input.current?.click()},chooseLabel),
            h('button',{type:'button',className:'ad-btn',disabled:disabled||libraryDisabled,title:libraryTooltip||'从个人资料库浏览并选择文件','aria-label':inputLabel+'，从个人资料库选择',onClick:onOpenLibrary},'从个人资料库选择'))
          : h('button',{type:'button',className:'ad-btn',disabled,'aria-label':inputLabel+'，选择文件',onClick:()=>input.current?.click()},'选择文件'),
        onRemoveFile&&files.length
          ? h('div',{className:'ad-staged-files'},
            ...files.map((file,idx)=>h('div',{key:file.name+':'+idx,className:'ad-staged-item'},
              h('span',{className:'ad-staged-name',title:file.name},file.name),
              file.size?h('span',{className:'ad-staged-size'},formatBytes(file.size)):null,
              h('button',{type:'button',className:'ad-btn ad-btn-sm',disabled,'aria-label':'移除 '+file.name,onClick:()=>onRemoveFile(idx)},'移除'))))
          : null);
    }
    const ReferencePanel=createReferencePanel(React,{
      api:referenceApi,
      sharedRequest,
      saveFile,
      confirmModal,
      onNotice:notice=>commit({notice}),
      onSharedRefresh:()=>void refreshSharedBootstrap(),
      onSelectChecklist:(file,checklistId)=>void leaveWith(()=>{
        commit({page:'start',...startPatch(state,{library:file,sharedChecklistId:checklistId||''}),error:'',notice:`已选用公共事项库：${file.name}，请继续添加送审资料包后开始核查。`});
      }),
      onEditState:({dirty,busy})=>{if(state.referenceDirty!==dirty||state.referenceBusy!==busy)commit({referenceDirty:dirty,referenceBusy:busy});},
      registerLeaveGuard:guard=>{referenceGuard=guard;return()=>{if(referenceGuard===guard){referenceGuard=undefined;if(state.referenceDirty||state.referenceBusy)commit({referenceDirty:false,referenceBusy:false});}};},
    });
    async function selectSharedChecklist(checklistId){
      if(!checklistId){
        updateStart({sharedChecklistId:'',...(state.start.sharedChecklistId?{library:null}:{})});
        return;
      }
      const meta=(state.sharedBootstrap?.checklists||[]).find(item=>item.id===checklistId);
      if(!meta)return;
      return action('正在读取公共标准事项库',async()=>{
        const {bytes,mediaType}=await sharedRequest('checklists/'+encodeURIComponent(checklistId)+'/bytes',{raw:true});
        const file=typeof File==='function'
          ? new File([bytes],meta.fileName,{type:mediaType||'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'})
          : {name:meta.fileName,size:bytes.byteLength};
        updateStart({library:file,sharedChecklistId:checklistId});
      });
    }
    async function importLibraryFileOnHost(current, fileIndex, libraryPath, name, role) {
      const url = hostApiUrl('data', location) + '?action=import-library';
      const response = await fetch(url, {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'import-library',
          sessionId: current.sessionId,
          requestId: current.requestId,
          revision: current.revision,
          workspaceId: current.workspaceId,
          fileIndex,
          path: libraryPath,
          name,
          role,
        }),
        signal: lifetime.signal,
      });
      const parsed = await readSafeJsonResponse(response, `本地导入资料库文件失败：${name}`);
      if (parsed.ok && !parsed.data?.error) {
        return { supported: true, data: parsed.data };
      }
      if (parsed.status === 404 || parsed.code === 'UNKNOWN_ACTION' || parsed.code === 'LIBRARY_UNAVAILABLE') {
        return { supported: false };
      }
      const error = new Error(parsed.message);
      error.code = parsed.code;
      error.status = parsed.status;
      throw error;
    }
    async function startAudit(){return action('准备审计',async()=>{
      const draft=state.start;
      let current=draft.attempt;
      if(current){
        const {launch}=await api({action:'launchRecover'});
        if(!launch||launch.requestId!==current.requestId)throw new Error('准备状态已变更，请重新打开发起审计核对原任务。');
        current={...current,...launch};updateStart({attempt:current});
        if(canReviseStart(current)){
          const existing=workspaceSnapshot().items.find(item=>item.workspaceId===draft.target);
          const title=draft.target==='new'?draft.name.trim():existing?.title;
          if(!title)throw new Error('请输入项目名称或选择已有审计项目');
          if(!catalogModel(draft.model))throw new Error(draft.model?'原审计模型已不在当前模型列表中，请重新选择后继续':'请选择审计模型');
          if(title!==current.title||draft.target!==current.target||JSON.stringify(draft.model)!==JSON.stringify(current.model)){
            const revised=await api('launchRevise',{requestId:current.requestId,revision:current.revision,title,target:draft.target,model:draft.model,workspacePath:existing?.path});
            current={...current,...revised.launch};updateStart({attempt:current});
          }
        }
      }
      if(!current){
        if(!catalogModel(draft.model))throw new Error(draft.model?'原审计模型已不在当前模型列表中，请重新选择后继续':'请选择审计模型');
        const existing=workspaceSnapshot().items.find(item=>item.workspaceId===draft.target);
        const title=draft.target==='new' ? draft.name.trim() || stripArchiveExtension(draft.packages[0]?.name) : existing?.title;
        if(!title)throw new Error('请选择审计项目');
        const browserFiles=[draft.library,...draft.packages];
        const {launch}=await api('launchBegin',{title,target:draft.target,model:draft.model,requestId:safeRandomUuid(),workspacePath:existing?.path,files:browserFiles.map((file,index)=>({name:file.name,bytes:file.size,role:index?'materials':'items',...(file.libraryPath?{libraryPath:file.libraryPath}:{})}))});
        current={...launch,browserFiles,missingFiles:browserFiles.map((_,index)=>index)};
        updateStart({attempt:current,started:true});
      }
      // The form selection is the user's current choice; the staged model is only
      // the fallback for a trusted recovery with no explicit choice.
      const selection=draft.model||current.model;
      if(!current.sent&&!catalogModel(selection))throw new Error(selection?'原审计模型已不在当前模型列表中，请重新选择后继续':'请选择审计模型，继续原任务');
      const keep=value=>{current={...current,...value};updateStart({attempt:current});};
      if(!current.workspacePath){const created=await api('createProject',{name:current.title,requestId:current.requestId});keep({...created.launch,workspacePath:created.workspacePath});}
      // A recorded workspaceId can outlive the native registry (reinstall or
      // data migration). Resolve the path again so Session creation uses a live id.
      if(!current.workspaceId||current.sessionAvailable===false){
        try{
          const workspace=remoteValue(await ctx.remote.workspace.create({path:current.workspacePath})).workspace;
          if(workspace.workspaceId!==current.workspaceId)keep({workspaceId:workspace.workspaceId});
        }catch(error){
          if(!current.workspacePath)throw error;
          // The project directory may have been removed with the old profile.
          try{const recreated=await api('createProject',{name:current.title,requestId:current.requestId});if(recreated.workspacePath)keep({...recreated.launch,workspacePath:recreated.workspacePath});}
          catch(inner){if(inner.code!=='PROJECT_EXISTS')throw error;}
          const workspace=remoteValue(await ctx.remote.workspace.create({path:current.workspacePath})).workspace;
          if(workspace.workspaceId!==current.workspaceId)keep({workspaceId:workspace.workspaceId});
        }
      }
      if(archived(current.sessionId)&&!current.sent)await ctx.workspaces.unarchiveSession(current.sessionId);
      // `prepared` records that the Session was created once, not that it still
      // exists. Recreate the same staged identity when the store definitively lost it.
      if(!current.prepared||current.sessionAvailable===false){
        if(current.sessionAvailable===false)updateStart({progress:'原对话记录已不存在，正在创建新的对话记录…'});
        const native=remoteValue(await ctx.remote.session.create({sessionId:current.sessionId,workspaceId:current.workspaceId,agentPreset:'audit-desktop'}));
        if(native.sessionId!==current.sessionId&&current.sessionAvailable!==false)throw new Error('对话记录身份与待继续任务不一致，请从审计历史核对原任务。');
        if(native.sessionId===current.sessionId)keep({sessionAvailable:true});
      }
      const modelChanged=!current.sent&&selection&&JSON.stringify(selection)!==JSON.stringify(current.model);
      keep((await api('launchSave',{requestId:current.requestId,revision:current.revision,workspaceId:current.workspaceId,...(modelChanged?{model:selection}:{})})).launch);
      if(!current.sent)remoteValue(await ctx.remote.session.selectModel({sessionId:current.sessionId,...selection}));
      rememberView();
      commit({sessionId:current.sessionId,view:'review',result:null,run:null,live:null});await retainSession(current.sessionId);
      for(let i=0;!current.sent&&i<current.files.length;i++){
        if(current.files[i].receiptId||current.files[i].importedPath)continue;
        let file=current.browserFiles[i];
        const libPath=file?.libraryPath||current.files[i].libraryPath;
        if(libPath){
          updateStart({progress:'本地导入 '+current.files[i].name+'…'});
          const localRes=await importLibraryFileOnHost(current,i,libPath,current.files[i].name,current.files[i].role);
          if(localRes.supported&&localRes.data?.launch){
            keep(localRes.data.launch);
            continue;
          }
          // Host does not support direct container-local library import (404); fall back to download + upload.
          file=await fetchLibraryFile({path:libPath,name:current.files[i].name},{libraryApiUrl,fetchFn:fetch,getLocation:()=>location,signal:lifetime.signal});
        }
        if(!file)throw new Error('请补选原附件：'+current.files[i].name+'。已入队的任务不会重复提交。');
        const uploaded=remoteValue(await ctx.fileUpload.upload(current.sessionId,file,file.name,lifetime.signal,p=>updateStart({progress:'上传 '+file.name+' · '+Math.round(p.loaded/(p.total||file.size||1)*100)+'%'})));
        keep((await api('launchSave',{requestId:current.requestId,revision:current.revision,workspaceId:current.workspaceId,fileIndex:i,receiptId:uploaded.receiptId})).launch);
      }
      if(!current.sent){
        updateStart({progress:'资料上传完成，开始审计'});
        const uploadedBlocks=current.files.filter(file=>file.receiptId&&!file.importedPath).map(file=>({type:'file',receiptId:file.receiptId}));
        const localFiles=current.files.filter(file=>file.importedPath);
        const localNote=localFiles.length?`（已从个人资料库本地导入 ${localFiles.length} 份资料：${localFiles.map(file=>file.name).join('、')}）`:'';
        remoteValue(await ctx.remote.session.prompt({sessionId:current.sessionId,requestId:current.requestId,mode:'queue',content:[...uploadedBlocks,{type:'text',text:'请按本次上传的事项库Excel审计资料包。导入本轮附件、逐项登记和核查实际文件内容及签章，逐项保存记录，实际问题形成独立底稿。技术读取失败请明确记录，不当作资料未提供。使用审计预设和本轮冻结参考库，完成后保存全部审计成果。'+localNote}],clientTimeZone:Intl.DateTimeFormat().resolvedOptions().timeZone}));
        keep((await api('launchSave',{requestId:current.requestId,revision:current.revision,workspaceId:current.workspaceId})).launch);
      }
      commit({page:'results',view:'review',start:startDefaults(),notice:'上传完成，审计任务已提交。'});await refresh();await pollSelected();
    });}
    function stageMaterialFiles(incoming){
      const merged=mergeStagedFiles(state.start.packages,incoming);
      const autoName=!state.start.name.trim()&&merged[0]?stripArchiveExtension(merged[0].name):undefined;
      updateStart({packages:merged,...(autoName?{name:autoName}:{})});
    }
    function StartAudit(){
      const ws = React.useSyncExternalStore(subscribeWorkspaces,workspaceSnapshot,workspaceSnapshot);
      const { name, target, library, sharedChecklistId, packages, attempt, progress, model } = state.start;
      const editable=canReviseStart(attempt);
      // Project/file binding may be frozen, but a catalog change before admission
      // must not strand a prepared task on a model that no longer exists.
      const modelEditable=!attempt||!attempt.sent;
      const selection = modelEditable ? model : attempt?.model || model;
      const modelStale=Boolean(selection&&!catalogModel(selection));
      const locked = Boolean(state.busy || !editable);
      const choices = catalogChoices();
      const singleModelReadonly = Boolean(state.singleWorkspace && choices.length === 1 && !modelStale && selection);
      const sharedChecklists = state.sharedBootstrap?.checklists || [];
      const inWebWorkbench = isWebSubpathMode(location);
      const libraryDisabled = !inWebWorkbench || state.libraryAvailable === false;
      const libraryTooltip = !inWebWorkbench
        ? '当前不在云端工作台环境，请使用“从本地选择”'
        : state.libraryAvailable === false
          ? '个人资料库服务暂不可达，请使用“从本地选择”'
          : '从个人资料库浏览并选用文件';
      const totalStagedBytes = (library?.size || 0) + packages.reduce((sum, f) => sum + (f.size || 0), 0);
      const stagedSummary = progress
        || (library && packages.length
          ? `已就绪：事项库 1 份（${library.name}）· 送审资料 ${packages.length} 份（合计 ${formatBytes(totalStagedBytes)}），确认无误后点击下方按钮开始核查。`
          : library
            ? `已选事项库：${library.name}（${formatBytes(library.size || 0)}）；请继续添加至少 1 份送审资料包。`
            : packages.length
              ? `已选送审资料 ${packages.length} 份（合计 ${formatBytes(totalStagedBytes)}）；请继续选择 1 份审计事项库 Excel。`
              : '请先选择 1 份审计事项库 Excel 与 1 份及以上送审资料包（支持分批添加多个压缩包或单据），确认后点击“开始智能取证核查”。');
      React.useEffect(()=>{void loadModels();},[]);
      return h('section',{className:'ad-stage ad-start'},
        attempt ? h('div',{className:'ad-resume',role:'status'}, h('strong',null,'待继续：'+attempt.title),
          h('p',null,attempt.sessionAvailable===false?'原对话记录已不存在；继续后将创建新的对话记录，并需重新选择原附件。'
            :editable?'项目尚未创建，可修改名称或选择已有项目后继续。':'已上传 '+attempt.files.filter(file=>file.receiptId||file.importedPath).length+'/'+attempt.files.length+' 个文件，继续使用原任务。')) : null,
        h('div',{className:'ad-start-fields'},
          state.singleWorkspace
            ? h('label',{className:'ad-field'},h('span',null,'项目名称'),
              h('input',{type:'text','aria-label':'项目名称',value:name,placeholder:'默认使用资料包名称',disabled:Boolean(state.busy),readOnly:!editable,
                onChange:event=>{if(editable)updateStart({name:event.target.value});}}))
            : h('label',{className:'ad-field'},h('span',null,'审计项目'),
              h('select',{'aria-label':'审计项目',value:target,disabled:locked,onChange:event=>updateStart({target:event.target.value})},
                h('option',{value:'new'},'新建项目'),
                ...ws.items.map(item=>h('option',{key:item.workspaceId,value:item.workspaceId},workspaceDisplayTitle(item.title,'默认工作区'))))),
          singleModelReadonly
            ? h('div',{className:'ad-field'},h('span',null,'审计模型'),
              h('div',{className:'ad-readonly-value','aria-label':'审计模型'},`${choices[0].groupName} · ${formatModelChoiceLabel(choices[0].choice,inWebWorkbench)}`))
            : h('label',{className:'ad-field'},h('span',null,'审计模型'),
              h('select',{'aria-label':'审计模型',value:modelStale?'':modelKey(selection),disabled:Boolean(state.busy || modelLoading || !modelEditable),onChange:event=>{
                const [provider,id]=JSON.parse(event.target.value);
                const choice=catalogModel({provider,model:id});if(!choice)return;
                const selected={provider,model:id};
                if(choice.reasoning?.defaultEffort)selected.reasoningEffort=choice.reasoning.defaultEffort;
                updateStart({model:selected});
              }},h('option',{value:'',disabled:true},modelLoading?'正在读取模型…':modelStale?'原模型已不可用，请重新选择':'请选择模型'),
                modelStale?h('option',{value:modelKey(selection),disabled:true},selection.provider+' / '+selection.model+'（原模型已不可用）'):null,
                ...selectableGroups().map(group=>h('optgroup',{key:group.id,label:group.name},...group.models.map(choice=>
                  h('option',{key:choice.id,value:modelKey({provider:group.id,model:choice.id})},formatModelChoiceLabel(choice,inWebWorkbench)))))))),
        !state.singleWorkspace && target==='new' ? h('label',{className:'ad-field'},h('span',null,'项目名称'),
          h('input',{type:'text',value:name,placeholder:'默认使用资料包名称',disabled:Boolean(state.busy),readOnly:!editable,
            onChange:event=>{if(editable)updateStart({name:event.target.value});}})) : null,
        !attempt && sharedChecklists.length ? h('label',{className:'ad-field'},h('span',null,'公共标准事项库'),
          h('select',{'aria-label':'公共标准事项库',value:sharedChecklistId||'',disabled:locked,onChange:event=>void selectSharedChecklist(event.target.value)},
            h('option',{value:''},'从本地或个人资料库选择事项库 Excel…'),
            ...sharedChecklists.map(item=>h('option',{key:item.id,value:item.id},`${item.name}（${item.fileName}）`)))) : null,
        modelError?h('p',{className:'ad-error',role:'alert'},modelError):null,
        modelStale&&!modelLoading?h('p',{className:'ad-warning',role:'status'},'原审计模型已不在当前模型列表中，请重新选择后继续。'):null,
        !modelLoading&&(!selectableGroups().length||modelCatalog?.failures?.length||modelError)?h(Button,{onClick:loadModels},'刷新模型列表'):null,
        h('div',{className:'ad-file-pickers'},...(attempt?attempt.files.map((file,index)=>h(FilePicker,{
          key:index,label:file.role==='items'?'审计事项库':'送审资料包',inputLabel:'补选 '+file.name,artwork:file.role==='items'?h(ui.FileTypeIcon,{kind:'excel',size:26}):h(ui.IconArchiveOutlineRegular,{size:23}),
          accept:file.role==='items'?'.xlsx,.xls':MATERIALS_EXTENSIONS.join(','),disabled:Boolean(state.busy||file.receiptId||file.importedPath),
          files:[attempt.browserFiles[index]||file],status:file.importedPath?'已本地导入':file.receiptId?'已上传':(attempt.browserFiles[index]||file.libraryPath)?'已选择':'请补选原文件',
          onFiles:files=>{const selected=files[0];if(!selected)return;
            if(selected.name!==file.name||selected.size!==file.bytes){commit({error:'请选择原文件：'+file.name});return;}
            const browserFiles=[...attempt.browserFiles];browserFiles[index]=selected;
            updateStart({attempt:{...attempt,browserFiles}});
          },
        })):[
          h(FilePicker,{label:'审计事项库',artwork:h(ui.FileTypeIcon,{kind:'excel',size:26}),accept:'.xlsx,.xls',disabled:locked,
            files:library?[library]:[],hint:sharedChecklistId?'已选用公共标准事项库模板，也可改选本地或资料库文件':'支持 .xlsx / .xls 审计事项表',
            status:sharedChecklistId?'来自公共标准事项库':undefined,
            onFiles:files=>updateStart({library:files[0]||null,sharedChecklistId:''}),
            onOpenLibrary:()=>commit({libraryPicker:{mode:'checklist'}}),
            libraryDisabled,libraryTooltip,
            onRemoveFile:()=>updateStart({library:null,sharedChecklistId:''})}),
          h(FilePicker,{label:'送审资料包',artwork:h(ui.IconArchiveOutlineRegular,{size:23}),accept:MATERIALS_EXTENSIONS.join(','),multiple:true,disabled:locked,
            files:packages,hint:'支持 .zip / .rar / .7z / .tar.gz / .tgz / .pdf / .ofd / .docx / .xlsx，可多选累加',
            onFiles:stageMaterialFiles,
            onOpenLibrary:()=>commit({libraryPicker:{mode:'materials'}}),
            libraryDisabled,libraryTooltip,
            onRemoveFile:idx=>updateStart({packages:packages.filter((_,i)=>i!==idx)})})])),
        progress || !attempt ? h('p',{className:'ad-start-status',role:'status','aria-live':'polite'},stagedSummary) : null,
        !attempt?h('div',{className:'ad-actions'},
          h(Button,{onClick:startAudit,primary:true,disabled:Boolean(state.busy)||!canStartAudit(state.start)||!catalogModel(model)},'开始智能取证核查'),
          library||packages.length?h(Button,{onClick:()=>updateStart({library:null,sharedChecklistId:'',packages:[]}),disabled:Boolean(state.busy)},'清空选择'):null):null,
        attempt&&!attempt.sent?h('div',{className:'ad-actions'},h(Button,{onClick:startAudit,primary:true,disabled:attempt.files.some((file,index)=>!file.receiptId&&!file.importedPath&&!file.libraryPath&&!attempt.browserFiles[index])},'继续上传并开始'),h(Button,{onClick:abandonStart},'放弃本次准备')):null);
    }
    function WordEditor({sessionId,kind}){
      const container=React.useRef(null),loadedRevision=React.useRef(state.result?.revision),failedRevision=React.useRef(undefined);
      const [reload,setReload]=React.useState(0);
      const [versions,setVersions]=React.useState([]);
      const version=state.wordVersion||'';
      const isHistoryVersion=Boolean(version);
      React.useEffect(()=>{
        const revision=state.result?.revision;
        // A failed load must not auto-retry the same revision in a loop; an explicit
        // retry bumps wordGeneration. loadedRevision only advances on real success.
        if(version||state.wordLoading||revision===loadedRevision.current||revision===failedRevision.current)return;
        if(state.wordDirty||state.documentMeta?.edited){if(!state.documentMeta?.analysisChanged)commit({documentMeta:{...state.documentMeta,analysisChanged:true}});return;}
        setReload(value=>value+1);
      },[state.result?.revision,state.wordLoading,state.wordDirty,state.documentMeta?.edited,version]);
      React.useEffect(()=>{
        const targetRevision=state.result?.revision;
        failedRevision.current=undefined;
        const controller=new AbortController();let active=true,handle,etag;word=undefined;commit({wordLoading:true,wordDirty:false,documentMeta:null});
        const url=hostApiUrl('document',location)+'?'+new URLSearchParams({session:sessionId,kind,...(version?{version}:{})});
        void(async()=>{
          const [history,response]=await Promise.all([
            api({action:'documentVersions',session:sessionId,kind},undefined,controller.signal),
            fetch(url,{credentials:'same-origin',signal:controller.signal}),
          ]);
          if(!active)return;setVersions(history.versions);
          if(!response.ok||isHtmlPayload(response.headers?.get?.('content-type')||'',''))throw new Error((await readSafeJsonResponse(response,'Word尚未就绪')).message);
          etag=response.headers.get('etag');if(!etag)throw new Error('Word缺少版本标识，不能保存');
          const bytes=new Uint8Array(await response.arrayBuffer());if(!active)return;
          commit({documentMeta:{digest:etag.replace(/^"|"$/g,''),edited:response.headers.get('x-document-edited')==='true',readOnly:false,sourceRevision:Number(response.headers.get('x-source-revision')),analysisChanged:response.headers.get('x-analysis-changed')==='true'}});
          handle=await mountWord(container.current,{bytes,name:kind==='record'?'审计记录.docx':'审计底稿.docx',readOnly:false,onDirty:dirty=>{if(active&&!isHistoryVersion)commit({wordDirty:dirty});},onError:error=>{if(active)commit({error:describe(error)});},onSave:async bytes=>{
            const response=await fetch(url,{method:'POST',credentials:'same-origin',headers:{'Content-Type':'application/vnd.openxmlformats-officedocument.wordprocessingml.document','If-Match':etag},body:bytes,signal:controller.signal});
            const parsed=await readSafeJsonResponse(response,'Word保存失败');
            if(!parsed.ok||parsed.data?.error)throw new Error(parsed.message);
            const value=parsed.data;
            etag=response.headers.get('etag')||value.digest;if(active)commit({documentMeta:value,notice:'Word已保存，导出使用此文件。'});
          }});
          if(!active){handle.destroy();return;}word=handle;loadedRevision.current=targetRevision;commit({wordLoading:false});
        })().catch(error=>{if(active&&!controller.signal.aborted){
          failedRevision.current=targetRevision;
          // A background reload must not replace a foreground action error.
          const message=describe(error);
          commit(state.error?{syncError:'Word加载失败：'+message,wordLoading:false}:{error:message,wordLoading:false});
        }});
        return()=>{active=false;controller.abort();handle?.destroy();if(word===handle)word=undefined;};
      },[sessionId,kind,version,reload,state.wordGeneration,isHistoryVersion]);
      return h('section',{className:'ad-word'},versions.length?h('label',{className:'ad-word-versions'},h('span',null,'文稿版本'),h('select',{'aria-label':'文稿版本',value:version,disabled:Boolean(state.busy)||state.wordLoading,onChange:event=>navigate({wordVersion:event.target.value})},h('option',{value:''},'当前文稿'),...versions.map(entry=>h('option',{key:entry.id,value:entry.id},entry.fileName)))):null,
        version?h('p',{className:'ad-muted'},'历史文稿保留原件，可查看和导出；保存修改请切换当前文稿。'):state.documentMeta?.analysisChanged?h('div',{className:'ad-word-update'},h('p',{className:'ad-warning'},'事项记录已更新。当前人工文稿保留，可核对修改或生成新版。'),h(Button,{onClick:createWordVersion,disabled:state.wordLoading},'生成新版Word')):null,
        state.wordLoading?h('p',{role:'status'},'正在打开Word…'):null,h('div',{ref:container,className:'ad-word-surface'}));
    }
    const AuditProcess=createAuditProcess(React,ui,fileName);
    const AuditSidebar=createAuditSidebar(React,AuditTaskActions,ui);
    function navigationActions(){return {
      onNavigate:navigate,onOpen:openAuditTask,onChat:openAuditChat,onDeleteTask:requestTaskDeletion,
      onToggleProject:(key,expanded)=>commit({expandedProjects:{...state.expandedProjects,[key]:expanded}}),
    };}
    function describeLastRead(last) {
      if (!last) return '';
      const locationText = last.searchOnly
        ? (last.scannedRange ? ' · 物理第'+last.scannedRange.from+'–'+last.scannedRange.to+'页' : ' · 扫描范围未记录')
        : (last.page ? ' · 第'+last.page+'页' : '');
      return (last.searchOnly ? '最近定位：' : '最近读取：') + fileName(last.path) + locationText;
    }
    function Progress({catalog}){
      const run=state.run,result=state.result,last=run?.reads?.length?run.reads[run.reads.length-1]:undefined,status=run?.status||'preparing';
      const live=nativeExecution(state.sessionId,catalog),execution=auditExecutionState({status,recordCount:result?.records.length||0},live,state.stoppingSession===state.sessionId),label=execution.label;
      const listed=state.list.some(item=>item.sessionId===state.sessionId);
      if (listed && !execution.canStop && !execution.waiting && status!=='failed' && !live?.lastAgentError && !state.nativeSessionError) return null;
      return h('section',{className:'ad-progress','aria-live':'polite'},
        h('div',{className:'ad-progress-summary'},h('strong',null,label),
          !listed && result?.items.length ? h('span',null,result.records.length+'/'+result.items.length+' 个登记事项有记录 · '+result.workpapers.length+' 份底稿') : null),
        live?.lastAgentError?h('p',{className:'ad-error'},live.lastAgentError):null,
        execution.canStop && last ? h('small',{title:last.path},describeLastRead(last)) : null,
        state.nativeSessionError?h('p',{className:'ad-warning'},state.nativeSessionError):null,
        h('div',{className:'ad-actions'},status==='failed'&&!execution.canStop&&!live?.unavailable?h('p',{className:'ad-muted'},'用左侧任务旁的会话图标打开原会话，处理错误后继续。'):null,execution.canStop?h(Button,{disabled:execution.stopping,onClick:()=>action('停止执行',async()=>{const sessionId=state.sessionId;remoteValue(await ctx.remote.session.cancel({sessionId}));if(state.sessionId===sessionId)commit({stoppingSession:state.live?.running?sessionId:null,notice:'已请求停止当前执行；待执行消息仍保留。'});await pollSelected();})},'停止执行'):null));
    }
    function ErrorFooter(){
      const run=state.run;if(!run)return null;
      const pending=run.errors.filter(error=>!error.resolved),recovered=run.errors.filter(error=>error.resolved);
      if (!run.reads.length && !run.errors.length && !state.checklistWarnings.length) return null;
      const operations={audit_list:'资料目录',audit_read:'资料读取',read:'资料读取',read_image:'原文页图',audit_record:'审计记录',audit_finish:'成果生成'};
      function row(error){
        const reason=/ENOENT|no such file/i.test(error.message)?'路径不存在；需要核对原文件位置':error.operation==='read_image'?'页图读取失败':error.operation==='audit_record'?'证据引用需要核对':error.operation==='audit_finish'?'成果生成失败':'操作失败';
        const target=error.itemId?'事项 '+error.itemId:error.path?fileName(error.path):operations[error.operation]||'审计操作';
        return h('details',{key:error.id,className:'ad-error-detail'},
          h('summary',{className:error.resolved?'ad-muted':'ad-error'},`${target} · ${error.resolved?'已恢复':reason}`),
          h('p',{className:'ad-muted'},(operations[error.operation]||error.operation)+(error.page?' · 第 '+error.page+' 页':'')),
          error.path?h('p',{className:'ad-error-path'},error.path):null,
          h('pre',null,error.message));
      }
      return h('footer',{className:'ad-errors'},pending.length||state.checklistWarnings.length?h('strong',{className:'ad-error'},'需要处理的异常'):null,
        ...state.checklistWarnings.map((warning,i)=>h('p',{key:'checklist-'+i,className:'ad-error'},warning)),
        ...pending.map(row),run.reads.length || recovered.length ? h('details',{className:'ad-recovered'},h('summary',null,'读取记录'),
          h('p',{className:'ad-muted'},`资料读取 ${run.reads.filter(read=>read.searchOnly!==true).length} 次 · 正文定位 ${run.reads.filter(read=>read.searchOnly===true).length} 次${recovered.length?' · 已恢复 '+recovered.length+' 项异常':''}。读取失败不代表资料缺失。`),
          run.reads.length ? h('p',{className:'ad-muted'},describeLastRead(run.reads[run.reads.length-1])) : null,...recovered.map(row)) : null);
    }
    const referenceTitles = { policy: '政策依据', classification: '问题分类', checklists: '公共事项库', admins: '审计管理员' };
    const viewGuides = {
      start: '第 1 步选定审计事项库 Excel → 第 2 步上传送审资料包 → 第 3 步点击「开始智能取证核查」自动生成审计记录与底稿',
      history: '集中查看本账号历次审计核查进度、原件取证记录与 Word 成果；首次使用可一键加载示范样例体验全流程',
      policy: '检索或维护定性引用所需的法规制度与内控条文库；已启动的审计任务自动锁定开审时的快照版本',
      classification: '维护审计发现问题的标准一、二、三级定性分类目录与典型示例，供生成审计底稿时规范归类',
      checklists: '全员共用的标准审计事项表 Excel 模板库；点击「用于发起审计」即可直接带入发起页开审',
      admins: '由平台管理员指派专职审计管理员，授权其统一维护公共标准事项库、政策依据与问题分类',
    };
    function Panel({SessionProvider,renderSlot}) {
      const s=React.useSyncExternalStore(subscribe,snapshot,snapshot);
      const catalog=React.useSyncExternalStore(subscribeSessions,sessionSnapshot,sessionSnapshot);
      const ws=React.useSyncExternalStore(subscribeWorkspaces,workspaceSnapshot,workspaceSnapshot);
      const r=s.result;
      const navigation=buildAuditNavigation({workspaces:ws,sessions:catalog,runs:s.list});
      const project=navigation.find(project=>project.sessions.some(row=>row.sessionId===s.sessionId));
      const title=r?.project.name||s.run?.name||project?.title||'准备审计';
      const startedAt=s.run?.createdAt||s.list.find(row=>row.sessionId===s.sessionId)?.createdAt||r?.createdAt;
      const viewTitle=s.page==='start'?'发起审计':s.page==='references'?(referenceTitles[s.referenceKind]||'参考库'):!s.sessionId?'审计历史':s.view==='word'?'审计成果':'审计过程';
      const taskPage=s.page==='results' && Boolean(s.sessionId);
      const accessibleTitle=taskPage ? [viewTitle,title,startedAt ? new Date(startedAt).toLocaleString() : ''].filter(Boolean).join(' · ') : viewTitle;
      const canManageReferences = s.sharedServiceEnabled
        ? Boolean(s.sharedBootstrap?.user?.canManage)
        : (s.sharedBootstrap ? Boolean(s.sharedBootstrap.user?.canManage) : true);
      const referenceExportUrl = kind => (s.sharedServiceEnabled || s.sharedBootstrap)
        ? sharedApiUrl('references/export?' + new URLSearchParams({ kind }))
        : hostApiUrl('data', location) + '?' + new URLSearchParams({ action: 'referenceExport', kind });
      const referencePanelKey = s.sharedServiceEnabled
        ? (s.sharedBootstrap ? 'shared-ready' : 'shared-unavailable')
        : 'local';
      const hasHistoryRuns = navigation.some(project => project.runs.length);
      const historyOverview = s.page === 'results' && !s.sessionId;
      const isHistoryVersion = Boolean(s.wordVersion);
      const processPending = s.sessionId && s.result == null && s.run == null ? (s.error ? 'error' : 'loading') : 'empty';
      const viewGuide = s.page === 'start'
        ? viewGuides.start
        : s.page === 'references'
          ? viewGuides[s.referenceKind] || viewGuides.policy
          : viewGuides.history;
      return h('div',{className:'ad-workbench'},
        h(AuditSidebar,{useAudit:select=>select(s),useWorkspaces:select=>select(ws),useSessions:select=>select(catalog),...navigationActions()}),
        h('main',{className:'audit-desktop','aria-label':accessibleTitle},
        taskPage
          ? h('h1',{className:'ad-sr-only'},viewTitle)
          : h('header',{className:'ad-top'},
            h('div',{className:'ad-top-copy'},
              h('div',{className:'ad-top-heading'},
                h('span',{className:'ad-top-brand'},'项目全过程智能审计'),
                h('span',{className:'ad-top-sep','aria-hidden':'true'},'·'),
                h('h1',null,viewTitle)),
              viewGuide ? h('p',{className:'ad-top-guide'},viewGuide) : null),
            (historyOverview&&hasHistoryRuns)||(s.page==='start'&&!s.start.attempt)
              ? h(Button,{onClick:loadDemoProject,disabled:Boolean(s.busy),title:'加载或打开完整示范审计样例项目'},'加载示范样例')
              : null),

        s.busy||s.notice?h('div',{role:'status',className:'ad-message'},s.busy||s.notice):null,
        s.syncError?h('div',{role:'status',className:'ad-message ad-warning ad-sync'},h('span',null,s.syncError),h(Button,{onClick:()=>action('重新同步',async()=>{await refresh();await pollSelected();})},'重新同步')):null,
        s.page==='start'?h(StartAudit):s.page==='references'?h('section',{className:'ad-stage'},h(ReferencePanel,{key:referencePanelKey,kind:s.referenceKind,canManage:canManageReferences,checklists:s.sharedBootstrap?.checklists||[],exportUrl:referenceExportUrl})):
        h('div',{className:'ad-body'},s.sessionId?h('section',{key:s.sessionId+':'+s.view,className:'ad-stage'+(s.view==='word'?' ad-word-view':'')},h(Progress,{catalog}),
            s.view==='word'?r?h(React.Fragment,null,
              h('div',{className:'ad-word-toolbar'},h('label',{className:'ad-word-choice'},h('span',null,'文稿'),h('select',{'aria-label':'文稿',value:s.wordKind,disabled:Boolean(s.busy),onChange:e=>navigate({wordKind:e.target.value,wordVersion:''})},h('option',{value:'record'},'审计记录'),h('option',{value:'workpaper'},'审计底稿'))),
                h('div',{className:'ad-actions'},isHistoryVersion?null:h(Button,{icon:ui.IconSaveOutlineRegular,onClick:()=>action('保存Word',async()=>{if(word)await word.save();}),disabled:!s.wordDirty||s.wordLoading,title:s.wordLoading?'正在打开Word':!s.wordDirty?'当前文稿没有未保存修改':'保存当前Word修改'},'保存Word'),h(Button,{icon:ui.IconDownloadOutlineRegular,primary:true,onClick:exportDocuments,disabled:!r.records.length||s.wordLoading,title:'导出当前选择的Word文件'},'导出Word'))),
              !isHistoryVersion && r.records.length ? h('p',{className:'ad-view-guide'},'在下方公文画布直接编辑《审计记录》或《审计底稿》，修改后先点「保存Word」再点「导出Word」下载正式文稿。') : null,
              r.records.length?h(WordEditor,{sessionId:s.sessionId,kind:s.wordKind}):h('p',{className:'ad-muted',role:'status'},'正在等待首份审计记录，生成后即可编辑和导出Word。')):
              h('p',{className:'ad-muted'},'审计记录保存后，Word初稿会在这里出现。'):
            s.checklists.length?h(React.Fragment,null,...s.checklists.map(checklist=>h(AuditProcess,{key:checklist.path,checklist,result:r,busy:Boolean(s.busy),onEvidence:value=>commit({preview:{...value,sessionId:s.sessionId}})}))):h(AuditProcess,{result:r,pending:processPending}),
            s.warnings.length?h('details',{className:'ad-warnings'},h('summary',null,'待核对 '+s.warnings.length),...s.warnings.map((warning,i)=>h('p',{key:i},warning))):null,s.view==='review'?h(ErrorFooter):null):
          h('section',{className:'ad-stage ad-empty'},
            h(ui.IconClockOutlineRegular,{size:26}),
            h('p',null,hasHistoryRuns?'选择左侧任务查看审计详情。':'还没有审计任务，可从“发起审计”开始。'),
            !hasHistoryRuns?h('div',{className:'ad-empty-demo'},
              h(Button,{primary:true,onClick:loadDemoProject,disabled:Boolean(s.busy)},'加载示范审计样例项目'),
              h('p',{className:'ad-empty-caption'},'一键生成含完整取证记录、数电发票(.ofd)验真证据链与可导出底稿的示范项目并自动打开详情。')):null)),
        s.error?h('footer',{role:'alert',className:'ad-error ad-message'},h('span',null,s.error),h('div',{className:'ad-actions'},h(Button,{onClick:()=>action('重新读取',async()=>{
          if(state.page==='start'){await recoverStart(true);await refresh();return;}
          await refresh();await pollSelected();if(state.page==='results'&&state.view==='word'&&!word)commit({wordGeneration:state.wordGeneration+1});
        })},'重新读取'),h(Button,{onClick:()=>commit({error:''})},'关闭'))):null,
        s.preview?h(evidencePreview.EvidencePreviewModal,{...s.preview,SessionProvider,renderSlot,onClose:()=>commit({preview:null})}):null,
        s.libraryPicker?h(LibraryPickerModal,{
          mode:s.libraryPicker.mode,
          onClose:()=>commit({libraryPicker:null}),
          onSelect:files=>{
            if(s.libraryPicker.mode==='checklist')updateStart({library:files[0]||null,sharedChecklistId:''});
            else stageMaterialFiles(files);
          },
        }):null,
        s.deleteTask?h(AuditTaskDelete,{task:s.deleteTask,busy:Boolean(s.busy),error:s.deleteError,onClose:()=>commit({deleteTask:null,deleteError:''}),onConfirm:deleteTask}):null,
        s.confirmDialog?h(ConfirmModal,{dialog:s.confirmDialog,onClose:()=>settleConfirm(false),onConfirm:()=>settleConfirm(true)}):null));
    }
    function styles(){
      const node=document.createElement('style');node.textContent=typeof __AUDIT_WORD_CSS__==='string'?__AUDIT_WORD_CSS__:'';document.head.append(node);return()=>node.remove();
    }
    let auditPanelActive = false;
    let pollLoopActive = false;
    let pollTimer = null;
    let bootstrapped = false;
    const pollingRef = { current: false };
    function isDocumentHidden() {
      return typeof document !== 'undefined' && document.hidden === true;
    }
    function shouldPoll() {
      return pollLoopActive && auditPanelActive && !isDocumentHidden();
    }
    function stopPollingTimer() {
      if (pollTimer !== null) {
        clearInterval(pollTimer);
        pollTimer = null;
      }
    }
    async function runPollCycle() {
      if (!shouldPoll() || pollingRef.current || lifetime.signal.aborted) return;
      pollingRef.current = true;
      try {
        await refresh();
        try { await pollSelected(); }
        catch (error) { commit({ syncError: displayError(error) }); }
      } finally {
        pollingRef.current = false;
      }
    }
    function syncPolling(immediate = false) {
      if (shouldPoll()) {
        if (!bootstrapped) {
          bootstrapped = true;
          void ctx.sessions.refresh().catch(error => commit({ notice: '对话记录状态暂不可读：' + describe(error) }));
          void recoverStart().catch(error => commit({ syncError: '准备状态暂不可读，请先核对审计历史：' + describe(error) }));
        }
        if (pollTimer === null) {
          pollTimer = setInterval(() => { void runPollCycle(); }, 6000);
        }
        if (immediate) void runPollCycle();
      } else {
        stopPollingTimer();
      }
    }
    /** The native main slot may unmount; the stable portal keeps unsaved audit editors alive. */
    function AuditMount(){
      const outlet=React.useRef(null);
      React.useLayoutEffect(()=>{
        outlet.current.appendChild(panelContainer);
        auditPanelActive=true;
        syncPolling(true);
        return()=>{
          auditPanelActive=false;
          syncPolling(false);
          panelParking.appendChild(panelContainer);
          if(state.preview)commit({preview:null});
        };
      },[]);
      return h('div',{className:'ad-panel-outlet',ref:outlet});
    }
    function AuditHost({SessionProvider,renderSlot}){
      return createPortal(h(Panel,{SessionProvider,renderSlot}),panelContainer);
    }
    function PendingHostRestartNotice() {
      const [restarting, setRestarting] = React.useState(false);
      const [restartError, setRestartError] = React.useState('');
      async function restartInstance() {
        if (restarting) return;
        setRestarting(true);
        setRestartError('');
        try {
          const response = await fetch(platformRestartUrl(), {
            method: 'POST',
            credentials: 'same-origin',
            headers: { 'Content-Type': 'application/json', 'X-DSH-Source': 'browser' },
            body: '{}',
          });
          const parsed = await readSafeJsonResponse(response, '重启请求失败');
          if (!parsed.ok) throw new Error(parsed.message);
          const value = parsed.data;
          const user = webUsername(location);
          window.location.href = value?.spawn_url || (user ? `/hub/spawn/${encodeURIComponent(user)}` : '/hub/home');
        } catch (cause) {
          setRestarting(false);
          setRestartError(describe(cause));
        }
      }
      return h('main', { className: 'audit-desktop' },
        h('section', { className: 'ad-stage ad-empty', 'data-testid': 'pending-restart-audit-desktop' },
          h('h1', null, '项目全过程智能审计已启用'),
          h('p', null, '当前工作台尚未完成项目全过程智能审计宿主路由装载，请重启工作台后即可进入。'),
          restartError ? h('p', { className: 'ad-error', role: 'alert' }, restartError) : null,
          h('div', { className: 'ad-actions' },
            h('button', { type: 'button', className: 'ad-btn ad-primary', disabled: restarting, onClick: restartInstance },
              restarting ? '正在重启工作台…' : '立即重启工作台启用'))));
    }
    return {inject:['layout','uiWorkspace','remote.session','remote.workspace','workspaces','fileUpload','fileActions',...EVIDENCE_PREVIEW_INJECT],apply(context){
      ctx=context;
      const EntryIcon=typeof ui.IconChecklistOutlineRegular==='function'
        ? ui.IconChecklistOutlineRegular
        : ({size=16})=>h('svg',{width:size,height:size,viewBox:'0 0 16 16',fill:'none','aria-hidden':true},h('path',{d:'M3 4.5h10M3 8h10M3 11.5h6',stroke:'currentColor',strokeWidth:'1.4',strokeLinecap:'round'}));
      if(!context?.fileUpload||!context?.remote?.session||!context?.workspaces?.list){
        registerAuditEntry(context,EntryIcon);
        context.effect(()=>styles(),'audit-desktop: panel style');
        let mountedMain=false;
        try{
          if(typeof context.slots?.inject==='function'){
            context.slots.inject('main',()=>context.slots.register({name:'main',key:PANEL,label:'项目全过程智能审计'},PendingHostRestartNotice));
            mountedMain=true;
          }
        }catch{}
        if(!mountedMain)context.slots.register({name:'main',key:PANEL,label:'项目全过程智能审计'},PendingHostRestartNotice);
        return;
      }
      lifetime = new AbortController();
      panelContainer=document.createElement('div');panelContainer.className='ad-panel-root';
      panelParking=document.createElement('div');panelParking.className='ad-panel-parking';panelParking.hidden=true;panelParking.inert=true;panelParking.setAttribute('aria-hidden','true');
      document.body.append(panelParking);panelParking.appendChild(panelContainer);
      evidencePreview=createEvidencePreview(React,{ctx,Modal,fileName});
      evidencePreview.register();
      registerAuditEntry(ctx,EntryIcon);
      ctx.effect(()=>styles(),'audit-desktop: panel style');
      ctx.slots.inject('main',()=>ctx.slots.register({name:'main',key:PANEL,label:'项目全过程智能审计'},AuditMount));
      ctx.slots.inject('shell.overlay',()=>ctx.slots.register({name:'shell.overlay',id:'audit-desktop-host',children:evidencePreview.children},AuditHost));
      const protect=event=>{if(state.wordDirty||referenceState().dirty){event.preventDefault();event.returnValue='';}};
      const follow=()=>{if(!/^#audit-desktop(?:\?|$)/.test(location.hash))return;ctx.layout.selectPanel(PANEL);const id=new URLSearchParams(location.hash.split('?')[1]||'').get('session');if(id&&state.result?.sessionId!==id)void open(id);};
      window.addEventListener('beforeunload',protect);window.addEventListener('hashchange',follow);window.addEventListener('popstate',follow);
      ctx.effect(()=>{
        pollLoopActive=true;
        const onVisibilityChange=()=>syncPolling(!isDocumentHidden());
        document.addEventListener?.('visibilitychange',onVisibilityChange);
        syncPolling(true);
        return()=>{
          pollLoopActive=false;
          stopPollingTimer();
          document.removeEventListener?.('visibilitychange',onVisibilityChange);
        };
      },'audit-desktop: project snapshots');
      ctx.effect(()=>()=>{auditPanelActive=false;pollLoopActive=false;stopPollingTimer();requestNumber++;lifetime.abort();if(confirmResolver)settleConfirm(false);word?.destroy();stopEvents?.();retained?.release();panelContainer.remove();panelParking.remove();window.removeEventListener('beforeunload',protect);window.removeEventListener('hashchange',follow);window.removeEventListener('popstate',follow);},'audit-desktop: navigation');
      queueMicrotask(follow);
    }};
  },
});
