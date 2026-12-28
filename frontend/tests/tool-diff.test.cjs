const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const Module = require('node:module');
const ts = require('typescript');

function loadTs(relPath) {
  const filename = path.resolve(__dirname, '..', relPath);
  const loaded = new Module(filename, module);
  loaded.filename = filename;
  loaded.paths = Module._nodeModulePaths(path.dirname(filename));
  loaded._compile(
    ts.transpileModule(fs.readFileSync(filename, 'utf8'), {
      compilerOptions: {
        module: ts.ModuleKind.CommonJS,
        target: ts.ScriptTarget.ES2020,
        esModuleInterop: true,
      },
    }).outputText,
    filename,
  );
  return loaded.exports;
}

const { extractToolDiff } = loadTs('src/components/chat/tool-diff.ts');

test('extractToolDiff builds unified diff from file_patch find/replace arguments', () => {
  const diff = extractToolDiff({
    id: 'tc_1',
    name: 'file_patch',
    status: 'done',
    arguments: JSON.stringify({
      path: 'src/app.ts',
      find: 'const a = 1;\nconst b = 2;',
      replace: 'const a = 1;\nconst b = 3;\nconst c = 4;',
    }),
    result: '{"path":"src/app.ts","replacements":1}',
  });

  assert.ok(diff);
  assert.equal(diff.additions, 2);
  assert.equal(diff.deletions, 1);
  assert.ok(diff.rawDiff.includes('--- a/src/app.ts'));
  assert.ok(diff.rawDiff.includes('+++ b/src/app.ts'));
  assert.ok(diff.rawDiff.includes('-const b = 2;'));
  assert.ok(diff.rawDiff.includes('+const b = 3;'));
  assert.ok(diff.rawDiff.includes('+const c = 4;'));
});

test('extractToolDiff builds unified diff from Edit old_string/new_string arguments', () => {
  const diff = extractToolDiff({
    id: 'tc_2',
    name: 'Edit',
    status: 'done',
    arguments: {
      file_path: 'frontend/page.tsx',
      old_string: 'return <div>Old</div>;',
      new_string: 'return <div>New</div>;',
    },
    result: 'The file has been updated.',
  });

  assert.ok(diff);
  assert.equal(diff.additions, 1);
  assert.equal(diff.deletions, 1);
  assert.ok(diff.rawDiff.includes('-return <div>Old</div>;'));
  assert.ok(diff.rawDiff.includes('+return <div>New</div>;'));
});

test('extractToolDiff builds addition diff from file_write content arguments', () => {
  const diff = extractToolDiff({
    id: 'tc_3',
    name: 'file_write',
    status: 'done',
    arguments: {
      path: 'hello.py',
      content: 'def hi():\n    return "hello"',
    },
  });

  assert.ok(diff);
  assert.equal(diff.additions, 2);
  assert.equal(diff.deletions, 0);
  assert.ok(diff.rawDiff.includes('+++ b/hello.py'));
  assert.ok(diff.rawDiff.includes('+def hi():'));
});

test('extractToolDiff preserves existing unified diff in tool output', () => {
  const unified = '--- a/foo.py\n+++ b/foo.py\n@@ -1,2 +1,2 @@\n-old\n+new\n same';
  const diff = extractToolDiff({
    id: 'tc_4',
    name: 'edit_file',
    status: 'done',
    arguments: {},
    output: unified,
  });

  assert.ok(diff);
  assert.equal(diff.additions, 1);
  assert.equal(diff.deletions, 1);
  assert.equal(diff.rawDiff, unified);
});

test('extractToolDiff handles capitalized Edits array from edit_file', () => {
  const diff = extractToolDiff({
    id: 'tc_5',
    name: 'edit_file',
    status: 'done',
    arguments: JSON.stringify({
      Path: '/workspace/app/main.py',
      Edits: [
        { Target: 'x = 1', Replacement: 'x = 2' },
        { Target: 'y = 3', Replacement: 'y = 4\nz = 5' },
      ],
    }),
    result: '{"output":"Applied 2 edits","is_error":false}',
  });

  assert.ok(diff);
  assert.equal(diff.additions, 3);
  assert.equal(diff.deletions, 2);
  assert.ok(diff.rawDiff.includes('-x = 1'));
  assert.ok(diff.rawDiff.includes('+x = 2'));
  assert.ok(diff.rawDiff.includes('+z = 5'));
});

test('extractToolDiff unwraps JSON-wrapped unified diff in result.output', () => {
  const unified = '--- a/bar.py\n+++ b/bar.py\n@@ -1,1 +1,1 @@\n-old\n+new';
  const diff = extractToolDiff({
    id: 'tc_6',
    name: 'edit_file',
    status: 'done',
    arguments: {},
    result: JSON.stringify({ output: unified, is_error: false }),
  });

  assert.ok(diff);
  assert.equal(diff.additions, 1);
  assert.equal(diff.deletions, 1);
  assert.equal(diff.rawDiff, unified);
});

test('extractToolDiff handles apply_patch patch argument', () => {
  const patch = '*** Begin Patch\n*** Update File: src/app.ts\n@@\n-const oldVal = 1;\n+const newVal = 2;\n*** End Patch';
  const diff = extractToolDiff({
    id: 'tc_7',
    name: 'apply_patch',
    status: 'done',
    arguments: { patch },
  });

  assert.ok(diff);
  assert.equal(diff.additions, 1);
  assert.equal(diff.deletions, 1);
  assert.equal(diff.rawDiff, patch);
});

test('extractToolDiff falls back to matching turn fileDiff when tool args omit old/new text', () => {
  const diff = extractToolDiff(
    {
      id: 'tc_8',
      name: 'file_write',
      status: 'done',
      arguments: { changes: [{ path: '/workspace/proj/src/app.ts', kind: 'update' }] },
      result: '{"status":"completed"}',
    },
    {
      has_changes: true,
      files: [
        {
          path: 'src/app.ts',
          status: 'modified',
          additions: 2,
          deletions: 1,
          diff: 'diff --git a/src/app.ts b/src/app.ts\n@@ -1,1 +1,2 @@\n-a\n+b\n+c',
        },
      ],
      total_additions: 2,
      total_deletions: 1,
      raw_diff: 'diff --git a/src/app.ts b/src/app.ts\n@@ -1,1 +1,2 @@\n-a\n+b\n+c',
    },
  );

  assert.ok(diff);
  assert.equal(diff.additions, 2);
  assert.equal(diff.deletions, 1);
  assert.ok(diff.rawDiff.includes('+c'));
});

test('equivalent edits have the same preview across agent formats', () => {
  const edits = [{ Target: 'old', Replacement: 'new' }];
  for (const [name, args] of [
    ['edit', { filePath: 'app.ts', oldString: 'old', newString: 'new' }],
    ['Edit', { file_path: 'app.ts', old_string: 'old', new_string: 'new' }],
    ['edit_file', { Path: 'app.ts', Edits: JSON.stringify(edits) }],
    ['edit_file', { Path: 'app.ts', Edits: edits.map(x => JSON.stringify(x)) }],
    ['file_patch', { path: 'app.ts', find: 'old', replace: 'new' }],
  ]) {
    const diff = extractToolDiff({ name, status: 'done', arguments: JSON.stringify(args) });
    assert.equal(diff?.rawDiff, '--- a/app.ts\n+++ b/app.ts\n@@ -1,1 +1,1 @@\n-old\n+new', name);
  }
});

test('uses real agent patches from input, result wrappers and Codex changes', () => {
  const patch = '@@ -8 +8 @@\n-old\n+new';
  for (const call of [
    { arguments: {}, result: JSON.stringify([{ type: "text", text: patch }]) },
    { arguments: { patchText: patch } }, { arguments: patch },
    { arguments: { changes: [{ path: 'a.ts', diff: patch }] } },
    { arguments: {}, result: JSON.stringify({ output: { metadata: { diff: patch } } }) },
    { arguments: {}, result: JSON.stringify({ content: [{ type: 'text', text: patch }] }) },
  ]) {
    assert.equal(extractToolDiff({ name: 'apply_patch', status: 'done', ...call })?.rawDiff, patch);
  }
});

test('empty sides and final newlines do not introduce phantom changes', () => {
  for (const [oldString, newString, additions, deletions] of [['', 'new\n', 1, 0], ['old\n', '', 0, 1]]) {
    const diff = extractToolDiff({ name: 'edit', arguments: { oldString, newString } });
    assert.equal(diff.additions, additions);
    assert.equal(diff.deletions, deletions);
  }
});

test('path-only edits use the specific matching file and never guess between ambiguous paths', () => {
  const fileDiff = { files: ['a/main.ts', 'b/main.ts'].map(path => ({ path, diff: '+' + path })) };
  const edit = filePath => extractToolDiff({ name: 'edit', status: 'done', arguments: { filePath } }, fileDiff);
  assert.equal(edit('/workspace/b/main.ts')?.rawDiff, '+b/main.ts');
  assert.equal(edit('main.ts'), null);
  assert.equal(edit('/tmp/outside.ts'), null);
});
