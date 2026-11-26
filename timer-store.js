'use strict';

const fs = require('fs');
const path = require('path');
const { EventEmitter } = require('events');

const DURATION_MS = 24 * 60 * 60 * 1000;
const VALID_STATUSES = new Set(['idle', 'running', 'paused', 'completed']);

function createInitialState(now) {
  return {
    status: 'idle',
    durationMs: DURATION_MS,
    startedAt: null,
    expiresAt: null,
    remainingMs: DURATION_MS,
    updatedAt: now,
  };
}

function finiteOrNull(value) {
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

class TimerStore extends EventEmitter {
  constructor(filePath, options = {}) {
    super();
    if (!filePath) throw new Error('TimerStore requires a state file path');

    this.filePath = filePath;
    this._now = typeof options.now === 'function' ? options.now : Date.now;
    this.state = this._load();
    this.expireIfNeeded();
  }

  _load() {
    let raw;
    try {
      raw = fs.readFileSync(this.filePath, 'utf8');
    } catch (err) {
      if (err.code !== 'ENOENT') {
        console.warn(`Could not read timer state: ${err.message}`);
      }
      return this._resetFile();
    }

    try {
      const state = this._normalize(JSON.parse(raw));
      if (!state) throw new Error('Invalid timer state shape');
      return state;
    } catch (err) {
      console.warn(`Invalid timer state file, starting fresh: ${err.message}`);
      this._backupCorruptFile();
      return this._resetFile();
    }
  }

  _normalize(raw) {
    if (!raw || typeof raw !== 'object' || !VALID_STATUSES.has(raw.status)) {
      return null;
    }

    const now = this._now();
    const startedAt = finiteOrNull(raw.startedAt);
    const expiresAt = finiteOrNull(raw.expiresAt);
    const updatedAt = finiteOrNull(raw.updatedAt) || now;
    let remainingMs = finiteOrNull(raw.remainingMs);

    if (raw.status === 'idle') {
      return {
        status: 'idle',
        durationMs: DURATION_MS,
        startedAt: null,
        expiresAt: null,
        remainingMs: DURATION_MS,
        updatedAt,
      };
    }

    if (raw.status === 'completed') {
      return {
        status: 'completed',
        durationMs: DURATION_MS,
        startedAt,
        expiresAt,
        remainingMs: 0,
        updatedAt,
      };
    }

    if (raw.status === 'paused') {
      if (remainingMs === null) remainingMs = DURATION_MS;
      remainingMs = Math.min(Math.max(0, remainingMs), DURATION_MS);
      return {
        status: 'paused',
        durationMs: DURATION_MS,
        startedAt,
        expiresAt,
        remainingMs,
        updatedAt,
      };
    }

    if (expiresAt === null) return null;

    const baseStart = startedAt === null ? expiresAt - DURATION_MS : startedAt;
    if (baseStart > now + DURATION_MS) return null;

    const cappedExpiresAt = Math.min(
      expiresAt,
      baseStart + DURATION_MS,
      now + DURATION_MS
    );

    return {
      status: 'running',
      durationMs: DURATION_MS,
      startedAt: baseStart,
      expiresAt: cappedExpiresAt,
      remainingMs: Math.max(0, cappedExpiresAt - now),
      updatedAt,
    };
  }

  _resetFile() {
    const state = createInitialState(this._now());
    this._persist(state);
    return state;
  }

  _backupCorruptFile() {
    try {
      fs.renameSync(this.filePath, `${this.filePath}.corrupt-${Date.now()}`);
    } catch (err) {
      console.warn(`Could not back up corrupt state file: ${err.message}`);
    }
  }

  _persist(state) {
    const directory = path.dirname(this.filePath);
    fs.mkdirSync(directory, { recursive: true });

    const tempFile = `${this.filePath}.${process.pid}.tmp`;
    const data = `${JSON.stringify(state, null, 2)}\n`;
    let fd;

    try {
      fd = fs.openSync(tempFile, 'w', 0o600);
      fs.writeFileSync(fd, data, 'utf8');
      fs.fsyncSync(fd);
      fs.closeSync(fd);
      fd = undefined;

      try {
        fs.renameSync(tempFile, this.filePath);
      } catch (err) {
        if (
          err.code === 'EEXIST' ||
          err.code === 'EPERM' ||
          err.code === 'EACCES' ||
          err.code === 'EBUSY'
        ) {
          fs.rmSync(this.filePath, { force: true });
          fs.renameSync(tempFile, this.filePath);
        } else {
          throw err;
        }
      }
    } catch (err) {
      if (fd !== undefined) {
        try {
          fs.closeSync(fd);
        } catch (closeErr) {
          // Ignore close errors; the original write error is more useful.
        }
      }
      try {
        fs.rmSync(tempFile, { force: true });
      } catch (cleanupErr) {
        // Ignore cleanup errors.
      }
      throw err;
    }
  }

  _commit(next, { emit = true } = {}) {
    this._persist(next);
    this.state = next;
    if (emit) this.emit('change', this.getState());
  }

  expireIfNeeded(now = this._now()) {
    const state = this.state;

    if (state.status === 'running' && state.expiresAt <= now) {
      this._commit({ ...state, status: 'completed', remainingMs: 0, updatedAt: now });
      return true;
    }

    if (state.status === 'paused' && state.remainingMs <= 0) {
      this._commit({ ...state, status: 'completed', remainingMs: 0, updatedAt: now });
      return true;
    }

    return false;
  }

  getState(now = this._now()) {
    this.expireIfNeeded(now);

    const state = this.state;
    const remainingMs =
      state.status === 'running'
        ? Math.max(0, state.expiresAt - now)
        : state.remainingMs;

    return {
      status: state.status,
      durationMs: DURATION_MS,
      remainingMs,
      startedAt: state.startedAt,
      expiresAt: state.expiresAt,
      serverTime: now,
    };
  }

  start() {
    const now = this._now();
    this.expireIfNeeded(now);
    if (this.state.status !== 'idle') return null;

    this._commit({
      status: 'running',
      durationMs: DURATION_MS,
      startedAt: now,
      expiresAt: now + DURATION_MS,
      remainingMs: DURATION_MS,
      updatedAt: now,
    });

    return this.getState(now);
  }

  pause() {
    const now = this._now();
    this.expireIfNeeded(now);
    if (this.state.status !== 'running') return null;

    const remainingMs = Math.max(0, this.state.expiresAt - now);
    if (remainingMs <= 0) return null;

    this._commit({
      ...this.state,
      status: 'paused',
      remainingMs,
      updatedAt: now,
    });

    return this.getState(now);
  }

  resume() {
    const now = this._now();
    this.expireIfNeeded(now);
    if (this.state.status !== 'paused' || this.state.remainingMs <= 0) return null;

    const remainingMs = Math.min(this.state.remainingMs, DURATION_MS);

    this._commit({
      ...this.state,
      status: 'running',
      startedAt: now,
      expiresAt: now + remainingMs,
      remainingMs,
      updatedAt: now,
    });

    return this.getState(now);
  }

  reset() {
    const now = this._now();
    this._commit(createInitialState(now));
    return this.getState(now);
  }
}

module.exports = { TimerStore, DURATION_MS };
