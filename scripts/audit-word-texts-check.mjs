import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { auditToolbarTexts } from '../src/client/audit-word-texts.js';

const editor = readFileSync(new URL('../src/client/audit-word-editor.js', import.meta.url), 'utf8');
const css = readFileSync(new URL('../src/client/audit-ui.css', import.meta.url), 'utf8');
const patch = readFileSync(new URL('../patches/superdoc@1.46.3.patch', import.meta.url), 'utf8');
const leaked = ['Undo', 'Font size', 'Image', 'Editing', 'undefined', 'unset', 'selected'];
for (const word of leaked) {
  assert.ok(!Object.values(auditToolbarTexts).includes(word), word);
}
for (const key of ['undo', 'fontSize', 'image', 'documentEditingMode', 'selected', 'unset', 'options', 'disabled']) {
  assert.equal(typeof auditToolbarTexts[key], 'string');
  assert.ok(auditToolbarTexts[key].trim());
}
assert.match(editor, /texts:\s*auditToolbarTexts/);
assert.match(css, /\.ad-panel-parking,\.ad-panel-parking\[hidden\]\{display:none !important\}/);
assert.match(css, /\.ad-btn\.ad-primary:disabled[^{]*\{[^}]*opacity:1/);
assert.match(css, /var\(--q-surface-3/);
assert.match(css, /var\(--q-text-disabled/);
assert.ok(patch.includes('#localizeToolbarAria'));
assert.ok(patch.includes('selectedLabel'));
assert.ok(patch.split('\n').some(line => line.startsWith('-') && line.includes('Toolbar separator')));
assert.ok(!patch.split('\n').some(line => line.startsWith('+') && line.includes('Toolbar separator')));
console.log('PASS word toolbar texts, parked panel, and disabled primary tokens');
