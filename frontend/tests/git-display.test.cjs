const {test} = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const ts = require('typescript');
const vm = require('node:vm');

const source = fs.readFileSync(path.resolve(__dirname, '../src/lib/git-display.ts'), 'utf8');
const out = ts.transpileModule(source, {compilerOptions: {module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020}}).outputText;
const context = {exports: {}, require: () => ({}), Intl, Date};
vm.runInNewContext(out, context);
const {formatRepositoryTime, labelChipStyle, mergeReadiness, countTaskItems, toggleTaskInMarkdown} = context.exports;

test('merge readiness follows mergeable_state, not just mergeable', () => {
  assert.equal(mergeReadiness(true, 'blocked'), 'blocked');
  assert.equal(mergeReadiness(true, 'unstable'), 'unstable');
  assert.equal(mergeReadiness(true, 'behind'), 'behind');
  assert.equal(mergeReadiness(true, 'clean'), 'clean');
  assert.equal(mergeReadiness(true, 'has_hooks'), 'clean');
  assert.equal(mergeReadiness(false, 'dirty'), 'conflicts');
  assert.equal(mergeReadiness(null, 'dirty'), 'conflicts');
  assert.equal(mergeReadiness(null, 'unknown'), 'unknown');
  assert.equal(mergeReadiness(true, undefined), 'clean');
  assert.equal(mergeReadiness(undefined, undefined), null);
});

test('relative time for the last month, absolute date after', () => {
  const now = Date.parse('2026-12-11T12:00:00Z');
  assert.equal(formatRepositoryTime('2026-12-11T10:00:00Z', 'en', now), '2 hours ago');
  assert.equal(formatRepositoryTime('2026-12-10T12:00:00Z', 'en', now), 'yesterday');
  assert.equal(formatRepositoryTime('2026-12-11T11:59:30Z', 'en', now), 'now');
  assert.equal(formatRepositoryTime('2026-12-11T10:00:00Z', 'tr', now), '2 saat önce');
  assert.match(formatRepositoryTime('2025-03-01T00:00:00Z', 'en', now), /2025/);
  assert.equal(formatRepositoryTime('', 'en', now), null);
  assert.equal(formatRepositoryTime('nope', 'en', now), null);
});

test('label chips keep the hue but mix text toward the foreground', () => {
  const style = labelChipStyle('a2eeef');
  assert.equal(style.color, 'color-mix(in srgb, #a2eeef 45%, var(--foreground))');
  assert.equal(labelChipStyle('#A2EEEF').backgroundColor, '#A2EEEF24');
  assert.equal(labelChipStyle(''), undefined);
  assert.equal(labelChipStyle('red'), undefined);
  assert.equal(labelChipStyle('12345;x'), undefined);
});

test('task lists toggle the right checkbox and ignore code fences', () => {
  const body = [
    '- [ ] first',
    '```',
    '- [ ] not a task (code)',
    '```',
    '  * [x] second',
    '1. [ ] third',
    '> - [ ] quoted',
  ].join('\n');
  assert.deepEqual({...countTaskItems(body)}, {done: 1, total: 4});
  const toggled = toggleTaskInMarkdown(body, 2, true);
  assert.match(toggled, /^1\. \[x\] third$/m);
  assert.match(toggled, /^- \[ \] not a task \(code\)$/m);
  const unchecked = toggleTaskInMarkdown(body, 1, false);
  assert.match(unchecked, /^  \* \[ \] second$/m);
  assert.equal(toggleTaskInMarkdown(body, 9, true), body);
});
