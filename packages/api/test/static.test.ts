import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { storageFor } from './fixtures/database.ts';
import { createApp } from './fixtures/app.ts';
import { openDatabase } from './fixtures/database.ts';
import { testConfig, testServer } from './helpers.ts';

const webRoots: string[] = [];

after(() => {
  for (const webRoot of webRoots) rmSync(webRoot, { recursive: true, force: true });
});

function makeWebRoot(): string {
  const webRoot = mkdtempSync(join(tmpdir(), 'tokkl-web-'));
  webRoots.push(webRoot);
  return webRoot;
}

test('page routes serve the app shell while API paths keep JSON 404s', async () => {
  const db = await openDatabase();
  const webRoot = makeWebRoot();
  writeFileSync(join(webRoot, 'index.html'), '<!doctype html><title>app</title>');
  const app = testServer(
    createApp({ storage: storageFor(db), config: { ...testConfig(db), webRoot }, setup: { code: null } }),
  );

  for (const path of ['/', '/reports', '/reports?range=last_week', '/projects', '/settings']) {
    const response = await app.request(path);
    assert.equal(response.status, 200, path);
    assert.match(response.headers.get('content-type') ?? '', /text\/html/, path);
  }
  const api = await app.request('/api/v9/nope');
  assert.equal(api.status, 403);
  const unknown = await app.request('/reports/api/v9/whatever', { method: 'POST' });
  assert.equal(unknown.status, 404);
  const csp = (await app.request('/')).headers.get('content-security-policy') ?? '';
  assert.match(csp, /default-src 'self'/);
});

test('assets are cached immutably, and a missing asset is a 404', async () => {
  const db = await openDatabase();
  const webRoot = makeWebRoot();
  writeFileSync(join(webRoot, 'index.html'), '<!doctype html>');
  mkdirSync(join(webRoot, 'assets'));
  writeFileSync(join(webRoot, 'assets', 'app-abc.js'), 'console.log(1)');
  const config = { ...testConfig(db), webRoot };
  const previous = process.cwd();
  process.chdir(webRoot);
  try {
    const app = testServer(createApp({ storage: storageFor(db), config, setup: { code: null } }));
    const hit = await app.request('/assets/app-abc.js');
    assert.equal(hit.status, 200);
    assert.match(hit.headers.get('cache-control') ?? '', /immutable/);
    const miss = await app.request('/assets/gone-123.js');
    assert.equal(miss.status, 404);
    assert.doesNotMatch(miss.headers.get('cache-control') ?? '', /immutable/);
  } finally {
    process.chdir(previous);
  }
});

test('the Pomodoro transition sounds are served from the app origin as WAV audio', async () => {
  // The web build copies packages/web/public into the web root, so serve the committed files as the build would.
  const sounds = fileURLToPath(new URL('../../web/public/sounds', import.meta.url));
  const db = await openDatabase();
  const webRoot = makeWebRoot();
  writeFileSync(join(webRoot, 'index.html'), '<!doctype html>');
  cpSync(sounds, join(webRoot, 'sounds'), { recursive: true });
  const app = testServer(
    createApp({ storage: storageFor(db), config: { ...testConfig(db), webRoot }, setup: { code: null } }),
  );

  for (const name of ['work-to-short-rest', 'short-rest-to-work', 'work-to-long-rest', 'long-rest-to-work']) {
    const file = `pomodoro-${name}.wav`;
    const response = await app.request(`/sounds/${file}`);
    assert.equal(response.status, 200, file);
    assert.equal(response.headers.get('content-type'), 'audio/wav', file);
    // Media falls back to default-src, so the browser plays only same-origin audio.
    const csp = response.headers.get('content-security-policy') ?? '';
    assert.match(csp, /default-src 'self'/, file);
    assert.doesNotMatch(csp, /media-src/, file);
    assert.deepEqual(Buffer.from(await response.arrayBuffer()), readFileSync(join(sounds, file)), file);
  }
});

test('the running timer chime is served from the app origin as WAV audio', async () => {
  const sounds = fileURLToPath(new URL('../../web/public/sounds', import.meta.url));
  const db = await openDatabase();
  const webRoot = makeWebRoot();
  writeFileSync(join(webRoot, 'index.html'), '<!doctype html>');
  cpSync(sounds, join(webRoot, 'sounds'), { recursive: true });
  const app = testServer(
    createApp({ storage: storageFor(db), config: { ...testConfig(db), webRoot }, setup: { code: null } }),
  );

  const file = 'running-timer-chime.wav';
  const response = await app.request(`/sounds/${file}`);
  assert.equal(response.status, 200);
  assert.equal(response.headers.get('content-type'), 'audio/wav');
  assert.deepEqual(Buffer.from(await response.arrayBuffer()), readFileSync(join(sounds, file)));
});

test('the app shell follows a rebuilt index.html without a restart', async () => {
  const db = await openDatabase();
  const webRoot = makeWebRoot();
  const index = join(webRoot, 'index.html');
  writeFileSync(index, '<!doctype html><script src="/assets/app-old.js"></script>');
  const app = testServer(
    createApp({ storage: storageFor(db), config: { ...testConfig(db), webRoot }, setup: { code: null } }),
  );
  const shell = async () => {
    const response = await app.request('/timer');
    assert.equal(response.headers.get('cache-control'), 'no-cache');
    return response.text();
  };
  assert.match(await shell(), /app-old/);
  assert.match(await shell(), /app-old/);
  writeFileSync(index, '<!doctype html><script src="/assets/app-new-and-longer.js"></script>');
  assert.match(await shell(), /app-new-and-longer/);
});
