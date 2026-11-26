'use strict';

require('dotenv').config();

const path = require('path');
const express = require('express');
const { initDb, DURATION_MS } = require('./db');

const PORT = Number(process.env.PORT || 3000);
const EXPIRE_CHECK_MS = 15 * 1000;

const app = express();
app.disable('x-powered-by');
app.use(express.json());
app.use(express.static(path.join(__dirname, 'public')));

let pool;

function toState(row, serverTime) {
  let remainingMs = Number(row.remaining_ms);

  if (row.status === 'running' && row.expires_at_ms != null) {
    remainingMs = Math.max(0, Number(row.expires_at_ms) - serverTime);
  }

  return {
    status: row.status,
    durationMs: Number(row.duration_ms),
    remainingMs,
    startedAt: row.started_at_ms == null ? null : Number(row.started_at_ms),
    expiresAt: row.expires_at_ms == null ? null : Number(row.expires_at_ms),
    serverTime,
  };
}

async function readState() {
  const now = Date.now();

  await pool.execute(
    `UPDATE timer_state
        SET status = 'completed', remaining_ms = 0
      WHERE id = 1
        AND ((status = 'running' AND expires_at_ms <= ?)
          OR (status = 'paused' AND remaining_ms <= 0))`,
    [now]
  );

  const [rows] = await pool.query(
    `SELECT status, duration_ms, started_at_ms, expires_at_ms, remaining_ms
       FROM timer_state WHERE id = 1`
  );

  return toState(rows[0], now);
}

async function withLockedState(fn) {
  const conn = await pool.getConnection();
  try {
    await conn.beginTransaction();

    const [rows] = await conn.query(
      `SELECT status, duration_ms, started_at_ms, expires_at_ms, remaining_ms
         FROM timer_state WHERE id = 1 FOR UPDATE`
    );
    const row = rows[0];
    const now = Date.now();

    if (
      (row.status === 'running' && row.expires_at_ms <= now) ||
      (row.status === 'paused' && row.remaining_ms <= 0)
    ) {
      await conn.execute(
        `UPDATE timer_state
            SET status = 'completed', remaining_ms = 0
          WHERE id = 1`
      );
      row.status = 'completed';
      row.remaining_ms = 0;
    }

    const applied = await fn(conn, row, now);
    await conn.commit();
    return applied ? readState() : null;
  } catch (err) {
    await conn.rollback();
    throw err;
  } finally {
    conn.release();
  }
}

function conflict(res, state) {
  return res.status(409).json({ error: 'Invalid timer state transition', state });
}

const actions = {
  async start(conn, row, now) {
    if (row.status !== 'idle') return null;

    const [result] = await conn.execute(
      `UPDATE timer_state
          SET status = 'running',
              started_at_ms = ?,
              expires_at_ms = ?,
              remaining_ms = duration_ms
        WHERE id = 1 AND status = 'idle'`,
      [now, now + DURATION_MS]
    );

    return result.affectedRows === 1;
  },

  async pause(conn, row, now) {
    if (row.status !== 'running') return null;

    const remainingMs = Math.max(0, Number(row.expires_at_ms) - now);
    if (remainingMs <= 0) return null;

    const [result] = await conn.execute(
      `UPDATE timer_state
          SET status = 'paused', remaining_ms = ?
        WHERE id = 1 AND status = 'running'`,
      [remainingMs]
    );

    return result.affectedRows === 1;
  },

  async resume(conn, row, now) {
    if (row.status !== 'paused' || row.remaining_ms <= 0) return null;

    const [result] = await conn.execute(
      `UPDATE timer_state
          SET status = 'running',
              started_at_ms = ?,
              expires_at_ms = ?,
              remaining_ms = LEAST(remaining_ms, duration_ms)
        WHERE id = 1 AND status = 'paused' AND remaining_ms > 0`,
      [now, now + Number(row.remaining_ms)]
    );

    return result.affectedRows === 1;
  },

  async reset(conn) {
    await conn.execute(
      `UPDATE timer_state
          SET status = 'idle',
              started_at_ms = NULL,
              expires_at_ms = NULL,
              remaining_ms = duration_ms
        WHERE id = 1`
    );

    return true;
  },
};

app.get('/api/timer', async (req, res) => {
  res.set('Cache-Control', 'no-store');
  res.json(await readState());
});

app.post('/api/timer/:action', async (req, res) => {
  const action = actions[req.params.action];
  if (!action) return res.status(404).json({ error: 'Unknown timer action' });

  const state = await withLockedState(action);
  if (!state) return conflict(res, await readState());

  res.set('Cache-Control', 'no-store');
  return res.json(state);
});

app.get('/api/health', async (req, res) => {
  try {
    await pool.query('SELECT 1');
    res.json({ ok: true, serverTime: Date.now() });
  } catch (err) {
    res.status(503).json({ ok: false, error: 'Database unavailable' });
  }
});

app.use('/api', (req, res) => {
  res.status(404).json({ error: 'Not found' });
});

app.use((err, req, res, next) => {
  console.error(err);
  res.status(500).json({ error: 'Internal server error' });
});

async function expireRunningTimers() {
  try {
    await pool.execute(
      `UPDATE timer_state
          SET status = 'completed', remaining_ms = 0
        WHERE id = 1
          AND ((status = 'running' AND expires_at_ms <= ?)
            OR (status = 'paused' AND remaining_ms <= 0))`,
      [Date.now()]
    );
  } catch (err) {
    console.error('Expiration check failed:', err.message);
  }
}

async function main() {
  pool = await initDb();
  await expireRunningTimers();

  const expiryInterval = setInterval(expireRunningTimers, EXPIRE_CHECK_MS);
  expiryInterval.unref();

  const server = app.listen(PORT, () => {
    console.log(`Countdown timer running at http://localhost:${PORT}`);
  });

  const shutdown = () => {
    clearInterval(expiryInterval);
    server.close(async () => {
      await pool.end();
      process.exit(0);
    });
  };

  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}

main().catch((err) => {
  console.error('Failed to start server:', err);
  process.exit(1);
});
