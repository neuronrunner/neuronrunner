const {test} = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const ts = require('typescript');
const vm = require('node:vm');

function loadPrLinks() {
  const source = fs.readFileSync(path.resolve(__dirname, '../src/lib/pr-links.ts'), 'utf8');
  const out = ts.transpileModule(source, {
    compilerOptions: {module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020},
  }).outputText;
  const context = {exports: {}, URL, URLSearchParams};
  vm.runInNewContext(out, context);
  return context.exports;
}

const {
  extractGitHubRepoSlug,
  buildPullRequestPath,
  parsePullRequestUrl,
  shouldRewriteGitHubPrLink,
  repoMatchesSlug,
  summarizePullRequestChecks,
  extractPrSummarySnippet,
  extractPullRequestLinksFromMarkdown,
} = loadPrLinks();

test('extractGitHubRepoSlug handles slugs, HTTPS URLs, and SSH remotes', () => {
  assert.equal(extractGitHubRepoSlug('neuronrunner/neuronrunner'), 'neuronrunner/neuronrunner');
  assert.equal(extractGitHubRepoSlug('https://github.com/neuronrunner/neuronrunner-cloud.git'), 'neuronrunner/neuronrunner-cloud');
  assert.equal(extractGitHubRepoSlug('https://github.com/acme/web/pull/12'), 'acme/web');
  assert.equal(extractGitHubRepoSlug('git@github.com:acme/api.git'), 'acme/api');
  assert.equal(extractGitHubRepoSlug('https://gitlab.com/acme/api'), null);
  assert.equal(extractGitHubRepoSlug(''), null);
});

test('buildPullRequestPath constructs encoded relative paths', () => {
  assert.equal(
    buildPullRequestPath(61, 'neuronrunner/neuronrunner'),
    '/pull-requests?repo=neuronrunner%2Fneuronrunner&pr=61'
  );
  assert.equal(
    buildPullRequestPath(12, 'acme/app', 'closed'),
    '/pull-requests?repo=acme%2Fapp&state=closed&pr=12'
  );
  assert.equal(buildPullRequestPath(7), '/pull-requests?pr=7');
});

test('parsePullRequestUrl parses internal and GitHub PR URLs and rejects non-PR links', () => {
  assert.deepEqual(
    JSON.parse(JSON.stringify(parsePullRequestUrl('/pull-requests?repo=acme/app&pr=42'))),
    {
      internalPath: '/pull-requests?repo=acme%2Fapp&pr=42',
      prNumber: 42,
      repo: 'acme/app',
      isGitHubUrl: false,
    }
  );
  assert.deepEqual(
    JSON.parse(JSON.stringify(parsePullRequestUrl('https://github.com/neuronrunner/neuronrunner/pull/61'))),
    {
      internalPath: '/pull-requests?repo=neuronrunner%2Fneuronrunner&pr=61',
      prNumber: 61,
      repo: 'neuronrunner/neuronrunner',
      isGitHubUrl: true,
    }
  );
  assert.equal(parsePullRequestUrl('https://github.com/acme/app/pull/99/files')?.prNumber, 99);
  assert.equal(parsePullRequestUrl('https://github.com/acme/app/pull/99/commits?foo=1#bar')?.prNumber, 99);
  assert.equal(parsePullRequestUrl('https://github.com/acme/app/pull/99/checks')?.prNumber, 99);

  // Reject non-PR GitHub routes and invalid links
  assert.equal(parsePullRequestUrl('https://github.com/acme/app/issues/12'), null);
  assert.equal(parsePullRequestUrl('https://github.com/acme/app/blob/main/index.ts'), null);
  assert.equal(parsePullRequestUrl('https://github.com/acme/app/commit/abc123'), null);
  assert.equal(parsePullRequestUrl('/pull-requests?repo=acme/app'), null);
  assert.equal(parsePullRequestUrl('https://example.com/pull/5'), null);
});

test('shouldRewriteGitHubPrLink matches exact workspace repo and same-owner submodules only', () => {
  const known = ['neuronrunner/neuronrunner-cloud'];
  assert.equal(shouldRewriteGitHubPrLink('neuronrunner/neuronrunner-cloud', known), true);
  assert.equal(shouldRewriteGitHubPrLink('neuronrunner/neuronrunner', known), true);
  assert.equal(shouldRewriteGitHubPrLink('NEURONRUNNER/NeuronRunner', known), true);
  assert.equal(shouldRewriteGitHubPrLink('facebook/react', known), false);
  assert.equal(shouldRewriteGitHubPrLink('neuronrunner/neuronrunner', []), false);
});

test('repoMatchesSlug matches github_repository or remote_url case-insensitively', () => {
  assert.equal(repoMatchesSlug({github_repository: 'Acme/Web'}, 'acme/web'), true);
  assert.equal(repoMatchesSlug({remote_url: 'git@github.com:acme/api.git'}, 'acme/api'), true);
  assert.equal(repoMatchesSlug({github_repository: 'acme/other'}, 'acme/api'), false);
});

test('summarizePullRequestChecks aggregates pending, passed, failed, neutral, and empty states', () => {
  assert.deepEqual(JSON.parse(JSON.stringify(summarizePullRequestChecks([]))), {
    total: 0, passed: 0, failed: 0, pending: 0, neutral: 0, overall: 'none',
  });
  assert.deepEqual(
    JSON.parse(JSON.stringify(summarizePullRequestChecks([
      {status: 'completed', conclusion: 'success'},
      {status: 'completed', conclusion: 'skipped'},
    ]))),
    {total: 2, passed: 1, failed: 0, pending: 0, neutral: 1, overall: 'success'}
  );
  assert.deepEqual(
    JSON.parse(JSON.stringify(summarizePullRequestChecks([
      {status: 'completed', conclusion: 'success'},
      {status: 'in_progress', conclusion: null},
    ]))),
    {total: 2, passed: 1, failed: 0, pending: 1, neutral: 0, overall: 'pending'}
  );
  assert.deepEqual(
    JSON.parse(JSON.stringify(summarizePullRequestChecks([
      {status: 'in_progress', conclusion: null},
      {status: 'completed', conclusion: 'failure'},
    ]))),
    {total: 2, passed: 0, failed: 1, pending: 1, neutral: 0, overall: 'failure'}
  );
  assert.deepEqual(
    JSON.parse(JSON.stringify(summarizePullRequestChecks([
      {status: 'completed', conclusion: 'neutral'},
    ]))),
    {total: 1, passed: 0, failed: 0, pending: 0, neutral: 1, overall: 'neutral'}
  );
});

test('extractPrSummarySnippet strips comments, code blocks, headings, and truncates cleanly', () => {
  const body = `
<!-- generated -->
## Summary
Fixes **login** crash on [settings](/settings) page.
\`\`\`ts
const ignored = true;
\`\`\`
![img](https://example.com/a.png)
`;
  assert.equal(extractPrSummarySnippet(body), 'Fixes login crash on settings page.');
  assert.equal(extractPrSummarySnippet('a'.repeat(50), 10), 'aaaaaaaaaa…');
  assert.equal(extractPrSummarySnippet(''), '');
});

test('extractPullRequestLinksFromMarkdown extracts, deduplicates, ignores code, and respects repo scope', () => {
  const md = [
    'Opened [PR #61](/pull-requests?repo=neuronrunner/neuronrunner&pr=61) and',
    'duplicate https://github.com/neuronrunner/neuronrunner/pull/61.',
    'Also see https://github.com/neuronrunner/neuronrunner-cloud/pull/96.',
    'External https://github.com/facebook/react/pull/123 must be ignored.',
    'Inline code `/pull-requests?repo=neuronrunner/neuronrunner&pr=99` must be ignored.',
    '```',
    'https://github.com/neuronrunner/neuronrunner/pull/88',
    '```',
  ].join('\n');

  const links = JSON.parse(
    JSON.stringify(extractPullRequestLinksFromMarkdown(md, ['neuronrunner/neuronrunner-cloud']))
  );
  assert.equal(links.length, 2);
  assert.equal(links[0].prNumber, 61);
  assert.equal(links[0].repo, 'neuronrunner/neuronrunner');
  assert.equal(links[1].prNumber, 96);
  assert.equal(links[1].repo, 'neuronrunner/neuronrunner-cloud');

  const capped = extractPullRequestLinksFromMarkdown(md, ['neuronrunner/neuronrunner-cloud'], 1);
  assert.equal(capped.length, 1);
});
