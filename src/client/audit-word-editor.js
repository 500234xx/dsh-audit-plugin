import { SuperDoc } from 'superdoc';
import 'superdoc/style.css';
import { auditToolbarTexts } from './audit-word-texts.js';

const DOCX = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';

/** Mount one local DOCX. Its exported bytes are the sole input to the Host save operation. */
export async function mount(container, { bytes, name = '成果.docx', readOnly = false, onDirty = () => {}, onSave, onError = () => {} }) {
  if (!(container instanceof HTMLElement)) throw new TypeError('DOCX editor requires an HTML container');
  if (!(bytes instanceof Uint8Array) || bytes.length < 4 || bytes[0] !== 0x50 || bytes[1] !== 0x4b) throw new TypeError('DOCX editor requires DOCX bytes');
  const original = bytes.slice();
  const wrapper = document.createElement('section');
  wrapper.className = 'audit-word-editor';
  const toolbar = document.createElement('div');
  const surface = document.createElement('div');
  toolbar.id = `audit-word-toolbar-${crypto.randomUUID()}`;
  surface.id = `audit-word-surface-${crypto.randomUUID()}`;
  wrapper.append(toolbar, surface);
  container.append(wrapper);
  let editor, ready = false, disposed = false, revision = 0, savedRevision = 0;
  let savedBytes = original, queue = Promise.resolve();
  let timer;
  function report(error) { onError(error instanceof Error ? error : new Error(String(error))); }
  function changed() {
    if (!ready || disposed || readOnly) return;
    revision++;
    onDirty(true);
  }
  function destroy() {
    if (disposed) return;
    disposed = true;
    clearTimeout(timer);
    editor?.destroy();
    wrapper.remove();
  }
  try {
    await new Promise((resolve, reject) => {
      timer = setTimeout(() => reject(new Error('Word编辑器打开超时')), 30_000);
      const failed = ({ error }) => {
        report(error);
        if (!ready) reject(error instanceof Error ? error : new Error(String(error)));
      };
      editor = new SuperDoc({
        selector: `#${surface.id}`, toolbar: `#${toolbar.id}`,
        document: new File([original], name, { type: DOCX }), documentMode: readOnly ? 'viewing' : 'editing',
        modules: { toolbar: { responsiveToContainer: true, texts: auditToolbarTexts } },
        telemetry: { enabled: false },
        onReady: () => { clearTimeout(timer); resolve(); },
        onEditorUpdate: changed,
        onCommentsUpdate: changed,
        onContentError: failed, onException: failed,
      });
    });
    ready = true;
  } catch (error) { destroy(); throw error; }

  async function capture() {
    if (disposed) throw new Error('Word编辑器已关闭');
    const atRevision = revision;
    if (atRevision === savedRevision) return { bytes: savedBytes.slice(), revision: atRevision };
    const blob = await editor.export({ exportType: ['docx'], triggerDownload: false, commentsType: 'external', isFinalDoc: false, fieldsHighlightColor: null });
    if (!(blob instanceof Blob)) throw new Error('Word编辑器未返回DOCX文件');
    const result = new Uint8Array(await blob.arrayBuffer());
    if (disposed) throw new Error('Word编辑器已关闭');
    return { bytes: result, revision: atRevision };
  }
  function serialize(task) {
    const next = queue.then(task);
    queue = next.catch(() => {});
    return next;
  }
  return {
    get dirty() { return revision !== savedRevision; },
    flush() { return serialize(async () => (await capture()).bytes); },
    save() {
      if (readOnly) return Promise.reject(new Error('历史文稿仅供查看，请切换当前文稿后编辑'));
      if (typeof onSave !== 'function') return Promise.reject(new Error('Word成果保存接口未配置'));
      return serialize(async () => {
        const value = await capture();
        await onSave(value.bytes.slice());
        if (!disposed) {
          savedBytes = value.bytes.slice(); savedRevision = value.revision;
          onDirty(revision !== savedRevision);
        }
        return value.bytes;
      });
    },
    destroy,
  };
}
