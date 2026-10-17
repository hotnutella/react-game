const assert = require('node:assert/strict');
const { test } = require('node:test');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const packagePath = require.resolve(process.env.REACT_GAME_PACKAGE || '../dist');
const packageRoot = path.resolve(path.dirname(packagePath), '..');
const { startProjectPreview, runProjectOperation } = require(path.join(packageRoot, 'project'));
const version = JSON.parse(fs.readFileSync(path.join(packageRoot, 'package.json'), 'utf8')).version;

function fixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'react-game-preview-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  for (const dir of ['src', 'public', 'scripts', 'node_modules/react-game']) fs.mkdirSync(path.join(root, dir), { recursive: true });
  const engine = path.join(root, 'node_modules/react-game');
  fs.cpSync(path.join(packageRoot, 'dist'), path.join(engine, 'dist'), { recursive: true });
  for (const file of ['package.json', 'project.js']) fs.copyFileSync(path.join(packageRoot, file), path.join(engine, file));
  fs.writeFileSync(path.join(root, 'package.json'), '{"version":"1.0.0"}');
  fs.writeFileSync(path.join(root, 'src/main.js'), '// source');
  fs.writeFileSync(path.join(root, 'secret.txt'), 'private');
  fs.writeFileSync(path.join(root, 'scripts/build.cjs'), `
const fs = require('node:fs');
const { createBuildIdentity } = require('react-game/project');
fs.mkdirSync('dist', { recursive: true });
fs.writeFileSync('dist/index.html', '<h1>Preview</h1>');
fs.writeFileSync('dist/game.js', '// artifact');
fs.writeFileSync('dist/build-info.json', JSON.stringify(createBuildIdentity(process.cwd()).info));
`);
  fs.writeFileSync(path.join(root, 'react-game.config.json'), JSON.stringify({
    schemaVersion: 1, id: 'preview-game', engine: { package: 'react-game', version },
    paths: { entry: 'src/main.js', assets: 'public', output: 'dist' },
    operations: {
      check: { command: 'node', args: ['-e', ''] }, build: { command: 'node', args: ['scripts/build.cjs'] },
      dev: { command: 'node', args: [] }, preview: { command: 'node', args: [] },
    },
  }));
  return root;
}

function request(url, pathname = '/', method = 'GET') {
  return new Promise((resolve, reject) => {
    const req = http.request(url + pathname, { method, agent: false }, res => {
      let body = '';
      res.setEncoding('utf8');
      res.on('data', chunk => { body += chunk; });
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body }));
    });
    req.on('error', reject);
    req.end();
  });
}

test('public preview validates startup, serves safe HTTP, rejects stale builds and closes its listener', { timeout: 15000 }, async t => {
  const root = fixture(t);
  await assert.rejects(startProjectPreview({ directory: root, port: 0 }), /successful production build/);
  const built = await runProjectOperation(root, 'build');
  assert.equal(built.status, 'succeeded', built.error);
  const preview = await startProjectPreview({ directory: root, port: 0 });
  t.after(() => preview.close());
  const response = await request(preview.url);
  assert.equal(response.status, 200);
  assert.equal(response.body, '<h1>Preview</h1>');
  assert.match(response.headers['content-type'], /text\/html/);
  assert.equal(response.headers['cache-control'], 'no-store');
  assert.equal(response.headers['x-content-type-options'], 'nosniff');
  const diagnostics = await request(preview.url, '/__react_game__/build-state');
  assert.equal(diagnostics.status, 200);
  assert.equal(JSON.parse(diagnostics.body).requestedBuildId, built.buildId);
  assert.equal(JSON.parse(diagnostics.body).lastSuccessfulBuildId, built.buildId);
  assert.equal(diagnostics.body.includes(root), false);
  assert.equal((await request(preview.url, '/__react_game__/build-state', 'POST')).status, 405);
  const head = await request(preview.url, '/', 'HEAD');
  assert.equal(head.status, 200);
  assert.equal(head.body, '');
  assert.equal(head.headers['content-length'], String(Buffer.byteLength(response.body)));
  assert.equal((await request(preview.url, '/game.js')).headers['content-type'], 'text/javascript; charset=utf-8');
  assert.equal((await request(preview.url, '/', 'POST')).status, 405);
  assert.equal((await request(preview.url, '/missing')).status, 404);
  assert.equal((await request(preview.url, '/%GG')).status, 400);
  assert.equal((await request(preview.url, '/%00')).status, 400);
  assert.equal((await request(preview.url, '/%2e%2e%2fsecret.txt')).status, 403);
  fs.symlinkSync(path.join(root, 'secret.txt'), path.join(root, 'dist/linked.txt'));
  assert.equal((await request(preview.url, '/linked.txt')).status, 403);
  fs.unlinkSync(path.join(root, 'dist/linked.txt'));
  await assert.rejects(startProjectPreview({ directory: root, port: Number(new URL(preview.url).port) }), { code: 'EADDRINUSE' });
  const stateFile = path.join(root, '.react-game/build-state.json');
  const successful = fs.readFileSync(stateFile, 'utf8');
  const state = JSON.parse(successful);
  for (const status of ['building', 'failed']) {
    fs.writeFileSync(stateFile, JSON.stringify({ ...state, status, buildId: null, artifactDigest: null }));
    assert.equal((await request(preview.url)).status, 503);
    const diagnostic = await request(preview.url, '/__react_game__/build-state');
    assert.equal(diagnostic.status, 200, 'the read-only status endpoint precedes the invalid-output gate');
    assert.equal(JSON.parse(diagnostic.body).status, status);
    assert.equal(JSON.parse(diagnostic.body).lastSuccessfulBuildId, built.buildId);
  }
  fs.writeFileSync(stateFile, successful);
  assert.equal((await request(preview.url)).status, 200);
  const metadataFile = path.join(root, 'dist/build-info.json');
  const metadata = fs.readFileSync(metadataFile);
  fs.unlinkSync(metadataFile);
  assert.equal((await request(preview.url)).status, 503, 'Webpack invalidation also stops an already-running preview.');
  fs.writeFileSync(metadataFile, metadata);
  fs.writeFileSync(path.join(root, 'src/main.js'), '// changed source');
  await assert.rejects(startProjectPreview({ directory: root, port: 0 }), /successful production build/);
  const rebuilt = await runProjectOperation(root, 'build');
  assert.equal(rebuilt.status, 'succeeded', rebuilt.error);
  assert.notEqual(rebuilt.buildId, built.buildId);
  assert.equal((await request(preview.url)).status, 503, 'An old preview cannot claim the new build identity.');
  await preview.close();
  await preview.close();
  await assert.rejects(request(preview.url), /ECONNREFUSED/);
  fs.writeFileSync(path.join(root, 'dist/game.js'), '// altered artifact');
  await assert.rejects(startProjectPreview({ directory: root, port: 0 }), /successful production build/);
});
