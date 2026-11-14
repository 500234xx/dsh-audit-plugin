/** Official staged-attachment discriminant at the actual AuditDesktop launchSave boundary. */
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { AuditDesktop } from '../lib/plugin.js';
import { LaunchStore } from '../lib/core/launches.js';

async function saveWith(receipt, check) {
  const root = await mkdtemp(join(tmpdir(), 'audit-native-upload-contract-'));
  try {
    const launches = new LaunchStore(root);
    const launch = await launches.begin({ requestId: 'native-upload', title: 'Fixture', target: 'existing',
      files: [{ name: 'items.xlsx', bytes: 1, role: 'items' }, { name: 'materials.zip', bytes: 1, role: 'materials' }] });
    const host = { launches,
      nativeContext: async () => ({ sessionId: launch.sessionId, workspace: root }),
      ensureRun: async () => ({}),
      launchEvents: async () => [],
      resolveLaunchReceipt: () => receipt,
      ctx: { get: () => undefined },
    };
    const response = await AuditDesktop.prototype.handleRequest.call(host, new Request('http://127.0.0.1/api/audit-desktop/data', {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ action: 'launchSave', requestId: launch.requestId, revision: launch.revision,
        fileIndex: 0, receiptId: 'native-receipt' }),
    }));
    await check(response, await launches.read());
  } finally { await rm(root, { recursive: true, force: true }); }
}
const attachment = { attachmentId: 'sha256:' + 'a'.repeat(64), name: 'items.xlsx', bytes: 1,
  mediaType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' };

test('launchSave accepts the official file wrapper and freezes its attachment identity', () => saveWith({ type: 'file', attachment }, async (response, saved) => {
  assert.equal(response.status, 200);
  assert.equal(saved.files[0].attachmentId, attachment.attachmentId);
  assert.equal(saved.files[0].receiptId, 'native-receipt');
}));

for (const [label, receipt] of [
  ['image receipt', { type: 'image', attachment }],
  ['retired flat receipt', attachment],
  ['different file', { type: 'file', attachment: { ...attachment, name: 'other.xlsx' } }],
]) test(`launchSave refuses ${label} without binding the selected file`, () => saveWith(receipt, async (response, saved) => {
  assert.ok(response.status >= 400);
  assert.equal((await response.json()).error.code, 'ATTACHMENT_NOT_LOCAL');
  assert.equal(saved.files[0].attachmentId, undefined);
  assert.equal(saved.files[0].receiptId, undefined);
}));
