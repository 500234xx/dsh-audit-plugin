/** Add a panel icon; the native sidebar owns its button, label and navigation. */
export function registerAuditEntry(ctx, ChecklistIcon) {
  return ctx.slots.inject('sidebar.panellist', () => ctx.slots.register({
    name: 'sidebar.panellist', id: 'audit-desktop', label: '项目全过程智能审计', order: 12,
  }, ChecklistIcon));
}
