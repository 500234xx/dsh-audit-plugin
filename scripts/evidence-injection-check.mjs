/** Actual Cordis service tracing over the production Client dependency declaration; no DOM, network or model. */
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import vm from 'node:vm';
import { test } from 'node:test';
const { EVIDENCE_PREVIEW_INJECT } = await import('../src/client/evidence-preview.js');
const require = createRequire(import.meta.url);
const { Context, Service } = require('@deepseek-ai/cordis');
const source = await readFile(new URL('../src/client/client.js', import.meta.url), 'utf8');
const match = /return \{inject:(.+?),apply\(context\)/.exec(source);
assert.ok(match, 'Read the actual audit Client plugin declaration');
const inject = vm.runInNewContext('(' + match[1] + ')', { EVIDENCE_PREVIEW_INJECT });
assert.ok(Array.isArray(inject));
class Dependency extends Service {
  constructor(ctx, key) { super(ctx, key); }
}
for (const namespace of ['workspaceFiles']) {
  test(`the production audit fiber can access the traced remote.${namespace} service`, async () => {
    const ctx = new Context();
    let reached = false, failure;
    try {
      const provider = ctx.plugin(scope => {
        for (const key of new Set([...inject, 'remote', 'remote.workspaceFiles'])) new Dependency(scope, key);
      });
      await provider.await();
      const consumer = ctx.plugin({ inject, apply(scope) {
        try {
          assert.equal(scope.remote[namespace].name, 'remote.' + namespace);
          reached = true;
        } catch (error) { failure = error; }
      } });
      await consumer.await();
      assert.equal(failure, undefined, failure?.message);
      assert.equal(reached, true, 'The actual production dependency declaration must activate its consumer');
    } finally { await ctx.fiber.dispose(); }
  });
}
