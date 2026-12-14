import { createEvidenceDocument } from './evidence-document.js';
import { isWebSubpathMode } from './urls.js';

/** Audit evidence modal chrome over unified @dsh-web/ui Univer & page-card renderers. */
export const EVIDENCE_PREVIEW_SLOT = 'audit.evidence.preview';
export const EVIDENCE_PREVIEW_INJECT = ['slots', 'sessions', 'remote', 'remote.workspaceFiles'];
export const EVIDENCE_PREVIEW_CHILDREN = { [EVIDENCE_PREVIEW_SLOT]: { kind: 'single', scope: 'session' } };

const CSS = `.ad-evidence-dialog{display:flex;margin:auto;padding:0;gap:0;max-height:calc(100dvh - var(--q-top-banner-h,0px) - 48px);transform:translateY(calc(var(--q-top-banner-h,0px) / 2));flex-direction:column;width:min(1160px,calc(100vw - 32px));height:min(860px,calc(100dvh - var(--q-top-banner-h,0px) - 48px));min-height:0;background:var(--q-glass-bg,var(--q-overlay,var(--dsw-alias-bg-layer-2)));backdrop-filter:var(--q-glass-blur,none);color:var(--q-text-1,var(--dsw-alias-label-primary));font-family:var(--q-font,var(--dsw-font-family));font-size:14px;line-height:22px;border:1px solid var(--q-border-luminous,var(--q-line-strong,var(--dsw-alias-border-l3)));border-radius:var(--q-radius-lg,var(--dsw-radius-xl));box-shadow:var(--q-shadow-modal,none);overflow:hidden}.ad-evidence-head{flex:none;padding:16px 20px;border-bottom:1px solid var(--q-line-strong,var(--dsw-alias-border-l2));display:flex;align-items:flex-start;justify-content:space-between;gap:16px}.ad-evidence-head>div{flex:1;min-width:0;max-height:min(34vh,320px);overflow:auto}.ad-evidence-head>button{flex:none;white-space:nowrap}.ad-evidence-head select{width:100%;min-width:0;box-sizing:border-box}.ad-evidence-head h2{font-size:16px;line-height:24px;font-weight:500;margin:0}.ad-evidence-head p{font-size:12px;color:var(--q-text-3,var(--dsw-alias-label-tertiary));margin:4px 0;overflow-wrap:anywhere}.ad-evidence-dialog button,.ad-evidence-dialog select{font:inherit;color:inherit;background:var(--q-surface-2,var(--dsw-alias-settings-card-fill));border:1px solid var(--q-line-strong,var(--dsw-alias-border-l3));border-radius:var(--q-radius-md,var(--dsw-radius-md));padding:6px 12px;max-width:100%}.ad-evidence-dialog button{cursor:pointer}.ad-evidence-dialog button:hover{background:var(--q-surface-3,var(--dsw-alias-interactive-bg-hover))}.ad-evidence-dialog button[aria-pressed="true"]{background:var(--q-brand-subtle,var(--q-surface-3));color:var(--q-brand,inherit);border-color:var(--q-brand,var(--q-line-strong))}.ad-evidence-dialog>:not(.ad-evidence-head){flex:1;min-height:0;display:flex;flex-direction:column}.ad-evidence-body{flex:1;min-height:0;display:flex;flex-direction:column;overflow:hidden}.ad-evidence-univer{flex:1;min-height:420px;display:flex;flex-direction:column;position:relative;overflow:hidden}.ad-evidence-univer .q-doc-buffer{flex:1;height:100%;min-height:420px;display:flex;flex-direction:column;position:relative}.ad-evidence-univer .q-doc-frame{flex:1;width:100%;height:100%;border:0}.ad-evidence-univer .q-doc-skel{padding:16px 20px;font-size:13px;color:var(--q-text-2,var(--dsw-alias-label-secondary))}.ad-evidence-pages-shell{flex:1;min-height:0;display:flex;flex-direction:column;overflow:hidden;background:var(--q-surface-1,var(--dsw-alias-bg-layer-1))}.ad-evidence-pages-bar{flex:none;display:flex;align-items:center;justify-content:space-between;gap:12px;padding:8px 20px;border-bottom:1px solid var(--q-line,var(--dsw-alias-border-l2));font-size:12px;color:var(--q-text-2,var(--dsw-alias-label-secondary))}.ad-evidence-zoom{display:flex;align-items:center;gap:6px;flex-wrap:wrap}.ad-evidence-zoom button{padding:3px 8px;font-size:12px}.ad-evidence-pages-list{flex:1;min-height:0;overflow:auto;padding:16px 20px;display:flex;flex-direction:column;align-items:center;gap:16px}.ad-evidence-page-card{margin:0;width:100%;display:flex;flex-direction:column;align-items:center;gap:6px;padding:10px;background:var(--q-bg,var(--dsw-alias-bg-layer-2));border:1px solid var(--q-line,var(--dsw-alias-border-l2));border-radius:var(--q-radius-md,var(--dsw-radius-md))}.ad-evidence-page-card.is-target{border-color:var(--q-brand,var(--q-line-strong))}.ad-evidence-page-card figcaption{font-size:12px;color:var(--q-text-3,var(--dsw-alias-label-tertiary))}.ad-evidence-page-card img{display:block;height:auto;border-radius:var(--q-radius-sm,4px)}.ad-evidence-status{padding:8px 20px;font-size:12px;color:var(--q-text-2,var(--dsw-alias-label-secondary));overflow-wrap:anywhere}.ad-evidence-error{color:var(--q-danger,var(--dsw-alias-state-error-primary));display:flex;align-items:center;gap:10px}.ad-evidence-image{flex:1;min-height:0;overflow:auto;text-align:center;padding:12px 20px}.ad-evidence-image img{max-width:100%;height:auto}.ad-evidence-text{flex:1;min-height:0;overflow:auto}.ad-evidence-text pre{white-space:pre-wrap;padding:0 20px;font-family:monospace}.ad-evidence-text-pages{display:flex;gap:12px;padding:12px 20px}.ad-evidence-dialog :focus-visible{outline:2px solid var(--q-brand,var(--dsw-alias-state-business-primary));outline-offset:2px}`;

const message = error => (error instanceof Error ? error.message : String(error));

/** Register once during plugin apply; Panel forwards its framework SessionProvider/renderSlot to Modal. */
export function createEvidencePreview(React, { ctx, Modal, fileName, bridge }) {
  if (typeof Modal !== 'function') throw new TypeError('Audit evidence preview requires the native DSH Modal');
  const h = React.createElement;
  const EvidenceDocument = createEvidenceDocument(React, { ctx, bridge });

  function EvidencePreviewHost(props) {
    return h(EvidenceDocument, {
      ...props,
      key: JSON.stringify([props.sessionId, props.evidence.path, props.evidence.position, props.evidence.locator]),
    });
  }

  function EvidencePreviewModal({
    evidence,
    evidences,
    itemTitle,
    checkpointTitle,
    relation,
    reason,
    sessionId,
    sessionReference,
    SessionProvider,
    renderSlot,
    onClose,
  }) {
    const list = (evidences || (Array.isArray(evidence) ? evidence : [evidence])).filter(value => value?.path);
    const listKey = JSON.stringify(list);
    const useDirectSnapshot = Boolean(bridge?.directSnapshot || isWebSubpathMode());
    const [selected, setSelected] = React.useState(0);
    const [reference, setReference] = React.useState(null);
    const [fallbackSnapshot, setFallbackSnapshot] = React.useState(false);
    const [retainWarning, setRetainWarning] = React.useState('');
    const [error, setError] = React.useState('');
    const current = list[Math.min(selected, Math.max(0, list.length - 1))];

    React.useEffect(() => {
      setSelected(0);
    }, [listKey, sessionId]);

    React.useEffect(() => {
      if (useDirectSnapshot) {
        setReference(null);
        setFallbackSnapshot(true);
        setRetainWarning('');
        setError('');
        return undefined;
      }
      const controller = new AbortController();
      let held;
      setReference(null);
      setFallbackSnapshot(false);
      setRetainWarning('');
      setError('');
      try {
        held = sessionReference || ctx.sessions.retain(sessionId, { source: 'controllerOperation', signal: controller.signal });
        Promise.resolve(held.ready)
          .then(() => {
            if (!controller.signal.aborted) setReference(held);
          })
          .catch(cause => {
            if (controller.signal.aborted) return;
            const errMsg = message(cause);
            if (bridge?.fetchImpl || typeof globalThis.fetch === 'function') {
              setRetainWarning(errMsg);
              setFallbackSnapshot(true);
            } else {
              setError(errMsg);
            }
          });
      } catch (cause) {
        const errMsg = message(cause);
        if (bridge?.fetchImpl || typeof globalThis.fetch === 'function') {
          setRetainWarning(errMsg);
          setFallbackSnapshot(true);
        } else {
          setError(errMsg);
        }
      }
      return () => {
        controller.abort();
        if (!sessionReference) held?.release();
      };
    }, [sessionId, sessionReference, useDirectSnapshot]);

    return h(Modal, { open: true, headless: true, title: '证据原文预览', className: 'ad-evidence-dialog', onClose },
      h('header', { className: 'ad-evidence-head' },
        h('div', null,
          h('h2', null, list.length === 1 ? fileName(current.path) : '证据原文'),
          list.length > 1
            ? h('select', {
              'aria-label': '选择证据',
              value: selected,
              onChange: event => setSelected(Number(event.target.value)),
            }, ...list.map((value, index) => h('option', { key: index, value: index }, `${index + 1}. ${fileName(value.path)} · ${value.locator || '未记录位置'}`)))
            : null,
          h('p', null, '引用定位：' + (current?.locator || '未记录具体位置')),
          itemTitle || checkpointTitle || reason || current?.support || current?.quote || current?.observation
            ? h('details', null,
              h('summary', null, '引用摘要'),
              h('p', null, checkpointTitle || itemTitle),
              reason ? h('p', null, (relation === 'contradict' ? '反证：' : '支持：') + reason) : current?.support ? h('p', null, current.support) : null,
              current?.quote ? h('p', null, current.quote) : null,
              current?.observation ? h('p', null, '视觉观察：' + current.observation) : null)
            : null),
        h('button', { type: 'button', 'data-modal-autofocus': true, 'aria-label': '关闭原文预览', onClick: onClose }, '关闭')),
      error
        ? h('p', { role: 'alert', className: 'ad-evidence-status ad-evidence-error' }, '原会话不可用：' + error)
        : fallbackSnapshot
          ? current
            ? h(EvidencePreviewHost, { evidence: current, sessionId, directSnapshot: true, retainError: retainWarning })
            : h('p', { className: 'ad-evidence-status' }, '当前事项没有已关联的文件证据')
          : !reference
            ? h('p', { role: 'status', className: 'ad-evidence-status' }, '正在关联原会话…')
            : current
              ? h(SessionProvider, {
                session: reference,
                empty: () => h('p', { role: 'alert' }, '原会话不可用，无法读取原文'),
              }, renderSlot(EVIDENCE_PREVIEW_SLOT, { evidence: current, sessionId }))
              : h('p', { className: 'ad-evidence-status' }, '当前事项没有已关联的文件证据'));
  }

  function register() {
    ctx.effect(() => {
      const style = document.createElement('style');
      style.textContent = CSS;
      document.head.append(style);
      return () => style.remove();
    });
    return ctx.slots.inject(EVIDENCE_PREVIEW_SLOT, () => ctx.slots.register({ name: EVIDENCE_PREVIEW_SLOT }, EvidencePreviewHost));
  }

  return { EvidencePreviewModal, children: EVIDENCE_PREVIEW_CHILDREN, inject: EVIDENCE_PREVIEW_INJECT, register };
}
