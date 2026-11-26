'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const http = require('http');
const os = require('os');
const path = require('path');

const { startServer } = require('../server');
const { DURATION_MS } = require('../timer-store');

function makeTempDataFile(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'timer-server-'));
  const file = path.join(dir, 'timer-state.json');
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return file;
}

async function readJson(response) {
  return { status: response.status, body: await response.json(), headers: response.headers };
}

test('serves the timer UI and health endpoint', async (t) => {
  const dataFile = makeTempDataFile(t);
  const handle = await startServer({ dataFile, port: 0 });
  t.after(() => handle.close());

  const page = await fetch(handle.url);
  assert.equal(page.status, 200);
  assert.match(page.headers.get('content-type'), /text\/html/);
  assert.match(page.headers.get('content-security-policy'), /default-src 'self'/);
  assert.equal(page.headers.get('x-content-type-options'), 'nosniff');
  assert.match(await page.text(), /id="timer-display"/);

  const health = await readJson(await fetch(`${handle.origin}/api/health`));
  assert.equal(health.status, 200);
  assert.equal(health.body.ok, true);
  assert.equal(typeof health.body.serverTime, 'number');
});

test('runs the timer API lifecycle', async (t) => {
  const dataFile = makeTempDataFile(t);
  const handle = await startServer({ dataFile, port: 0 });
  t.after(() => handle.close());

  const initial = await readJson(await fetch(`${handle.origin}/api/timer`));
  assert.equal(initial.status, 200);
  assert.equal(initial.body.status, 'idle');
  assert.equal(initial.body.remainingMs, DURATION_MS);
  assert.equal(initial.headers.get('cache-control'), 'no-store');

  const started = await readJson(
    await fetch(`${handle.origin}/api/timer/start`, { method: 'POST' })
  );
  assert.equal(started.status, 200);
  assert.equal(started.body.status, 'running');
  assert.equal(started.body.remainingMs, DURATION_MS);

  const conflict = await readJson(
    await fetch(`${handle.origin}/api/timer/start`, { method: 'POST' })
  );
  assert.equal(conflict.status, 409);
  assert.equal(conflict.body.error, 'Invalid timer state transition');
  assert.equal(conflict.body.state.status, 'running');

  const paused = await readJson(
    await fetch(`${handle.origin}/api/timer/pause`, { method: 'POST' })
  );
  assert.equal(paused.status, 200);
  assert.equal(paused.body.status, 'paused');
  assert.ok(paused.body.remainingMs > 0);

  const resumed = await readJson(
    await fetch(`${handle.origin}/api/timer/resume`, { method: 'POST' })
  );
  assert.equal(resumed.status, 200);
  assert.equal(resumed.body.status, 'running');

  const reset = await readJson(
    await fetch(`${handle.origin}/api/timer/reset`, { method: 'POST' })
  );
  assert.equal(reset.status, 200);
  assert.equal(reset.body.status, 'idle');
  assert.equal(reset.body.remainingMs, DURATION_MS);
});

test('returns 404 for unknown actions and API paths', async (t) => {
  const dataFile = makeTempDataFile(t);
  const handle = await startServer({ dataFile, port: 0 });
  t.after(() => handle.close());

  const unknownAction = await readJson(
    await fetch(`${handle.origin}/api/timer/explode`, { method: 'POST' })
  );
  assert.equal(unknownAction.status, 404);
  assert.equal(unknownAction.body.error, 'Unknown timer action');

  const unknownPath = await readJson(
    await fetch(`${handle.origin}/api/does-not-exist`)
  );
  assert.equal(unknownPath.status, 404);

  const unknownPage = await fetch(`${handle.origin}/does-not-exist`);
  assert.equal(unknownPage.status, 404);
  assert.match(await unknownPage.text(), /Not found/);
});

test('rejects cross-origin requests', async (t) => {
  const dataFile = makeTempDataFile(t);
  const handle = await startServer({ dataFile, port: 0 });
  t.after(() => handle.close());

  const response = await fetch(`${handle.origin}/api/timer`, {
    headers: { Origin: 'https://example.com' },
  });
  assert.equal(response.status, 403);
  assert.equal((await response.json()).error, 'Forbidden');

  const hostStatus = await new Promise((resolve, reject) => {
    const request = http.request(
      {
        host: '127.0.0.1',
        port: handle.port,
        path: '/api/timer',
        headers: { Host: 'evil.example' },
      },
      (res) => {
        res.resume();
        resolve(res.statusCode);
      }
    );
    request.on('error', reject);
    request.end();
  });
  assert.equal(hostStatus, 403);
});

test('rejects malformed JSON bodies with a 400', async (t) => {
  const dataFile = makeTempDataFile(t);
  const handle = await startServer({ dataFile, port: 0 });
  t.after(() => handle.close());

  const response = await fetch(`${handle.origin}/api/timer/start`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: '{',
  });

  assert.equal(response.status, 400);
  const body = await response.json();
  assert.equal(body.error, 'Invalid request');
});

test('keeps timer state across server restarts', async (t) => {
  const dataFile = makeTempDataFile(t);
  const first = await startServer({ dataFile, port: 0 });
  t.after(() => first.close());

  const started = await readJson(
    await fetch(`${first.origin}/api/timer/start`, { method: 'POST' })
  );
  assert.equal(started.body.status, 'running');

  await first.close();

  const second = await startServer({ dataFile, port: 0 });
  t.after(() => second.close());

  const reloaded = await readJson(await fetch(`${second.origin}/api/timer`));
  assert.equal(reloaded.status, 200);
  assert.equal(reloaded.body.status, 'running');
  assert.equal(reloaded.body.expiresAt, started.body.expiresAt);
  assert.ok(reloaded.body.remainingMs > 0);
  assert.ok(reloaded.body.remainingMs <= DURATION_MS);
});
