'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const { TimerStore, DURATION_MS } = require('../timer-store');

function makeTempStoreFile(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'timer-store-'));
  const file = path.join(dir, 'timer-state.json');
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return file;
}

function writeState(file, state) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, `${JSON.stringify(state, null, 2)}\n`, 'utf8');
}

test('creates an idle state and persists it', (t) => {
  const file = makeTempStoreFile(t);
  const now = 1_700_000_000_000;
  const store = new TimerStore(file, { now: () => now });

  const state = store.getState();
  assert.equal(state.status, 'idle');
  assert.equal(state.remainingMs, DURATION_MS);
  assert.equal(state.startedAt, null);
  assert.equal(state.expiresAt, null);

  const saved = JSON.parse(fs.readFileSync(file, 'utf8'));
  assert.equal(saved.status, 'idle');
  assert.equal(saved.remainingMs, DURATION_MS);
});

test('runs the start, pause, resume, complete lifecycle', (t) => {
  const file = makeTempStoreFile(t);
  let now = 1_700_000_000_000;
  const store = new TimerStore(file, { now: () => now });

  const started = store.start();
  assert.equal(started.status, 'running');
  assert.equal(started.startedAt, now);
  assert.equal(started.expiresAt, now + DURATION_MS);
  assert.equal(started.remainingMs, DURATION_MS);

  now += 60 * 60 * 1000;
  const paused = store.pause();
  assert.equal(paused.status, 'paused');
  assert.equal(paused.remainingMs, 23 * 60 * 60 * 1000);

  now += 30 * 60 * 1000;
  const resumed = store.resume();
  assert.equal(resumed.status, 'running');
  assert.equal(resumed.startedAt, now);
  assert.equal(resumed.expiresAt, now + 23 * 60 * 60 * 1000);

  now = resumed.expiresAt - 1000;
  const almostDone = store.getState();
  assert.equal(almostDone.status, 'running');
  assert.equal(almostDone.remainingMs, 1000);

  now = resumed.expiresAt;
  const completed = store.getState();
  assert.equal(completed.status, 'completed');
  assert.equal(completed.remainingMs, 0);
  assert.equal(store.start(), null);
  assert.equal(store.resume(), null);
});

test('rejects invalid transitions', (t) => {
  const file = makeTempStoreFile(t);
  let now = 1_700_000_000_000;
  const store = new TimerStore(file, { now: () => now });

  assert.equal(store.pause(), null);
  assert.equal(store.resume(), null);

  store.start();
  assert.equal(store.start(), null);
  assert.equal(store.resume(), null);

  store.pause();
  assert.equal(store.pause(), null);

  store.reset();
  assert.equal(store.getState().status, 'idle');
  assert.equal(store.getState().remainingMs, DURATION_MS);
});

test('reloads a paused timer with its remaining time', (t) => {
  const file = makeTempStoreFile(t);
  let now = 1_700_000_000_000;
  const first = new TimerStore(file, { now: () => now });

  first.start();
  now += 2 * 60 * 60 * 1000;
  first.pause();

  const second = new TimerStore(file, { now: () => now });
  const state = second.getState();
  assert.equal(state.status, 'paused');
  assert.equal(state.remainingMs, 22 * 60 * 60 * 1000);
});

test('reloads a running timer using its expiry timestamp', (t) => {
  const file = makeTempStoreFile(t);
  let now = 1_700_000_000_000;
  const first = new TimerStore(file, { now: () => now });

  const started = first.start();
  now += 4 * 60 * 60 * 1000;

  const second = new TimerStore(file, { now: () => now });
  const state = second.getState();
  assert.equal(state.status, 'running');
  assert.equal(state.expiresAt, started.expiresAt);
  assert.equal(state.remainingMs, 20 * 60 * 60 * 1000);
});

test('marks an expired running timer as completed on load', (t) => {
  const file = makeTempStoreFile(t);
  const now = 1_700_000_000_000;
  writeState(file, {
    status: 'running',
    durationMs: DURATION_MS,
    startedAt: now - 25 * 60 * 60 * 1000,
    expiresAt: now - 60 * 60 * 1000,
    remainingMs: 0,
    updatedAt: now - 25 * 60 * 60 * 1000,
  });

  const store = new TimerStore(file, { now: () => now });
  const state = store.getState();
  assert.equal(state.status, 'completed');
  assert.equal(state.remainingMs, 0);

  const saved = JSON.parse(fs.readFileSync(file, 'utf8'));
  assert.equal(saved.status, 'completed');
});

test('completes a paused timer with no time left and allows reset', (t) => {
  const file = makeTempStoreFile(t);
  const now = 1_700_000_000_000;
  writeState(file, {
    status: 'paused',
    durationMs: DURATION_MS,
    startedAt: now - 60_000,
    expiresAt: null,
    remainingMs: 0,
    updatedAt: now - 60_000,
  });

  const store = new TimerStore(file, { now: () => now });
  assert.equal(store.getState().status, 'completed');
  assert.equal(store.resume(), null);

  const reset = store.reset();
  assert.equal(reset.status, 'idle');
  assert.equal(reset.remainingMs, DURATION_MS);
});

test('recovers from a corrupt state file and keeps a backup', (t) => {
  const file = makeTempStoreFile(t);
  fs.writeFileSync(file, '{not valid json', 'utf8');

  const store = new TimerStore(file, { now: () => 1_700_000_000_000 });
  assert.equal(store.getState().status, 'idle');
  assert.equal(store.getState().remainingMs, DURATION_MS);

  const backups = fs
    .readdirSync(path.dirname(file))
    .filter((name) => name.startsWith('timer-state.json.corrupt-'));
  assert.equal(backups.length, 1);
});

test('caps a tampered running duration at 24 hours', (t) => {
  const file = makeTempStoreFile(t);
  const now = 1_700_000_000_000;
  writeState(file, {
    status: 'running',
    durationMs: DURATION_MS,
    startedAt: now - 60 * 60 * 1000,
    expiresAt: now + 100 * 60 * 60 * 1000,
    remainingMs: 100 * 60 * 60 * 1000,
    updatedAt: now - 60 * 60 * 1000,
  });

  const store = new TimerStore(file, { now: () => now });
  const state = store.getState();
  assert.equal(state.status, 'running');
  assert.ok(state.remainingMs <= DURATION_MS);
  assert.equal(state.expiresAt, now + 23 * 60 * 60 * 1000);
});

test('clamps a paused remaining time to 24 hours', (t) => {
  const file = makeTempStoreFile(t);
  const now = 1_700_000_000_000;
  writeState(file, {
    status: 'paused',
    durationMs: DURATION_MS,
    startedAt: now - 1000,
    expiresAt: null,
    remainingMs: 100 * 60 * 60 * 1000,
    updatedAt: now - 1000,
  });

  const store = new TimerStore(file, { now: () => now });
  const state = store.getState();
  assert.equal(state.status, 'paused');
  assert.equal(state.remainingMs, DURATION_MS);
});
