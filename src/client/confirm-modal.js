/** Reusable Qingheng async confirmation modal; Escape, scrim, close × and Cancel all resolve false. */
export function createConfirmModal(React, { Modal } = {}) {
  const h = React.createElement;
  const closeGlyph = () => h('svg', { width: 16, height: 16, viewBox: '0 0 16 16', fill: 'none', 'aria-hidden': 'true' },
    h('path', { d: 'M4 4l8 8M12 4l-8 8', stroke: 'currentColor', strokeWidth: '1.5', strokeLinecap: 'round' }));

  return function ConfirmModal({ dialog, onClose, onConfirm }) {
    React.useEffect(() => {
      if (!dialog || typeof Modal === 'function' || typeof document === 'undefined' || typeof document.addEventListener !== 'function') {
        return undefined;
      }
      const onKey = event => {
        if (event.key === 'Escape') {
          event.preventDefault?.();
          onClose();
        }
      };
      document.addEventListener('keydown', onKey);
      return () => document.removeEventListener?.('keydown', onKey);
    }, [dialog, onClose]);

    if (!dialog) return null;
    const title = dialog.title || '请确认操作';
    const cancelLabel = dialog.cancelLabel || '取消';
    const confirmLabel = dialog.confirmLabel || '确认';
    const confirmClass = dialog.danger ? 'ad-btn ad-danger' : 'ad-btn ad-primary';

    const body = [
      h('header', { key: 'head', className: 'ad-confirm-head' },
        h('h2', null, title),
        h('button', {
          type: 'button',
          className: 'ad-icon-btn',
          'aria-label': '关闭确认窗口',
          title: '关闭',
          onClick: onClose,
        }, closeGlyph())),
      h('p', { key: 'msg' }, dialog.message || ''),
      h('div', { key: 'actions', className: 'ad-actions' },
        h('button', {
          type: 'button',
          className: 'ad-btn',
          'data-modal-autofocus': true,
          onClick: onClose,
        }, cancelLabel),
        h('button', {
          type: 'button',
          className: confirmClass,
          onClick: onConfirm,
        }, confirmLabel)),
    ];

    if (typeof Modal === 'function') {
      return h(Modal, {
        open: true,
        headless: true,
        title,
        className: 'ad-delete-dialog ad-confirm-dialog',
        onClose,
      }, ...body);
    }

    return h('div', {
      className: 'ad-confirm-scrim',
      onClick: onClose,
    }, h('div', {
      role: 'dialog',
      'aria-modal': 'true',
      'aria-label': title,
      className: 'ad-delete-dialog ad-confirm-dialog',
      onClick: event => event.stopPropagation?.(),
    }, ...body));
  };
}
