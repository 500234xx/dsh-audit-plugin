/**
 * Agent-process artifacts (skills, glossary, ADRs, scratch files) must stay out of
 * the corresponding-source package. The release recipe is the authority; this check
 * proves the current setup files are invisible to it.
 */
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { listBusinessSourceFiles, PUBLIC_RELEASE_DOCUMENTS, BUSINESS_SOURCE_ROOTS, BUSINESS_SOURCE_FILES } from './release-resources.mjs';
const root = fileURLToPath(new URL('../', import.meta.url));
const files = await listBusinessSourceFiles(root);
const forbidden = files.filter(file =>
  file.startsWith('.zcode/') || file.startsWith('.scratch/') ||
  file === 'AGENTS.md' || file === 'GLOSSARY.md' || file.startsWith('docs/adr/') ||
  file === 'CLAUDE.md' || file.startsWith('specs/') || file.startsWith('.specify/'));
assert.deepEqual(forbidden, [], 'Agent/process artifacts leaked into the source selection: ' + forbidden.join(', '));
for (const file of PUBLIC_RELEASE_DOCUMENTS) assert.ok(files.includes(file), 'Public release document missing from the source package: ' + file);
for (const file of ['package.json', 'tsconfig.json', 'cordis.patch.yml']) assert.ok(files.includes(file), 'Reviewed root file missing from the source package: ' + file);
assert.ok(BUSINESS_SOURCE_ROOTS.includes('src') && BUSINESS_SOURCE_FILES.includes('package.json'));
assert.ok(files.every(file => !file.includes('private.expected')), 'Private expected files must never enter the source package');
console.log(JSON.stringify({ kind: 'setup-artifacts', files: files.length, publicDocuments: PUBLIC_RELEASE_DOCUMENTS.length, forbidden: 0 }));
