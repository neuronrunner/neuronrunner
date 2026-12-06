const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');
const Module = require('node:module');
const { execFileSync } = require('node:child_process');
const ts = require('typescript');

// Load src/lib/env.ts with a fake `import.meta.env` and `window`.
function loadEnv({ viteEnv = {}, windowConfig } = {}) {
  const filename = path.resolve(__dirname, '../src/lib/env.ts');
  const source = fs.readFileSync(filename, 'utf8').replace(/import\.meta\.env/g, '__VITE_ENV__');
  const compiled = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 } });
  const loaded = new Module(filename, module);
  loaded.filename = filename;
  const prevWindow = global.window;
  global.__VITE_ENV__ = viteEnv;
  if (windowConfig === undefined) delete global.window; else global.window = { __NR_CONFIG__: windowConfig };
  try { loaded._compile(compiled.outputText, filename); } finally {
    delete global.__VITE_ENV__;
    if (prevWindow === undefined) delete global.window; else global.window = prevWindow;
  }
  return loaded.exports.env;
}

test('build-time VITE_API_URL is used when there is no runtime config', () => {
  assert.equal(loadEnv({ viteEnv: { VITE_API_URL: 'https://api.build.example/' }, windowConfig: {} }).API_URL, 'https://api.build.example');
});

test('runtime config from /config.js overrides the build-time value', () => {
  const env = loadEnv({ viteEnv: { VITE_API_URL: 'https://api.build.example' }, windowConfig: { API_URL: 'https://api.runtime.example///' } });
  assert.equal(env.API_URL, 'https://api.runtime.example');
});

test('empty runtime values fall back to build-time, then to localhost', () => {
  assert.equal(loadEnv({ viteEnv: { VITE_API_URL: 'https://b.example' }, windowConfig: { API_URL: '' } }).API_URL, 'https://b.example');
  assert.equal(loadEnv({ windowConfig: {} }).API_URL, 'http://localhost:8000');
});

test('works without a window (prerender / node)', () => {
  assert.equal(loadEnv({ viteEnv: { VITE_API_URL: 'https://b.example' } }).API_URL, 'https://b.example');
});

test('runtime google and turnstile ids override build-time ones', () => {
  const env = loadEnv({ viteEnv: { VITE_GOOGLE_CLIENT_ID: 'build-g' }, windowConfig: { GOOGLE_CLIENT_ID: 'run-g', TURNSTILE_SITE_KEY: 'run-t' } });
  assert.equal(env.GOOGLE_CLIENT_ID, 'run-g');
  assert.equal(env.TURNSTILE_SITE_KEY, 'run-t');
});

test('the container entrypoint writes a valid, injection-safe config.js', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nr-config-'));
  const script = fs.readFileSync(path.resolve(__dirname, '../docker-entrypoint.d/40-runtime-config.sh'), 'utf8')
    .replace('/usr/share/nginx/html/config.js', path.join(dir, 'config.js'));
  const scriptPath = path.join(dir, 'run.sh');
  fs.writeFileSync(scriptPath, script, { mode: 0o755 });
  const nasty = 'https://api.example.com/"; window.pwned=1; //\\';
  execFileSync('sh', [scriptPath], { env: { PATH: process.env.PATH, API_URL: nasty, GOOGLE_CLIENT_ID: 'g-id' } });
  const sandbox = { window: {} };
  vm.runInNewContext(fs.readFileSync(path.join(dir, 'config.js'), 'utf8'), sandbox);
  assert.equal(sandbox.window.__NR_CONFIG__.API_URL, nasty);
  assert.equal(sandbox.window.__NR_CONFIG__.GOOGLE_CLIENT_ID, 'g-id');
  assert.equal(sandbox.window.pwned, undefined);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('the app shell loads /config.js before the bundle and the default file is a no-op', () => {
  const html = fs.readFileSync(path.resolve(__dirname, '../index.html'), 'utf8');
  assert.ok(html.indexOf('/config.js') !== -1 && html.indexOf('/config.js') < html.indexOf('/src/main.tsx'));
  const sandbox = { window: {} };
  vm.runInNewContext(fs.readFileSync(path.resolve(__dirname, '../public/config.js'), 'utf8'), sandbox);
  assert.equal(Object.keys(sandbox.window.__NR_CONFIG__).length, 0);
});
