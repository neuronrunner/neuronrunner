const {test} = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const ts = require('typescript');
const vm = require('node:vm');
const {renderToStaticMarkup} = require('react-dom/server');

function loadDots() {
  const source = fs.readFileSync(path.resolve(__dirname, '../src/components/loading-dots.tsx'), 'utf8');
  const out = ts.transpileModule(source, {compilerOptions: {module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020, jsx: ts.JsxEmit.ReactJSX}}).outputText;
  const context = {exports: {}, require};
  vm.runInNewContext(out, context);
  return context.exports;
}

test('chat loading indicator is three small pulsing dots', () => {
  const {ChatLoadingDots} = loadDots();
  const html = renderToStaticMarkup(ChatLoadingDots());
  assert.equal((html.match(/animate-pulse/g) || []).length, 3);
  assert.equal((html.match(/<span/g) || []).length, 3);
  assert.match(html, /role="status"/);
});

test('cold-start copy exists for reserving the machine and for running setup', () => {
  for (const lang of ['en', 'tr']) {
    const chat = require(`../src/locales/${lang}/chat.json`);
    assert.ok(chat.composer.reservingEnvironment, `${lang} reserving`);
    assert.ok(chat.composer.settingUpEnvironment, `${lang} setting up`);
    assert.notEqual(chat.composer.reservingEnvironment, chat.composer.settingUpEnvironment);
  }
});
