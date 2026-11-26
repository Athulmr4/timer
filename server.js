'use strict';

const path = require('path');
const express = require('express');
const { TimerStore, DURATION_MS } = require('./timer-store');

const DEFAULT_EXPIRE_CHECK_MS = 15 * 1000;
const PUBLIC_DIR = path.join(__dirname, 'public');
const ACTIONS = new Set(['start', 'pause', 'resume', 'reset']);

function setSecurityHeaders(req, res, next) {
  res.set({
    'Content-Security-Policy': [
      "default-src 'self'",
      "script-src 'self'",
      "style-src 'self'",
      "img-src 'self' data:",
      "font-src 'self'",
      "connect-src 'self'",
      "object-src 'none'",
      "base-uri 'none'",
      "form-action 'none'",
      "frame-ancestors 'none'",
      "frame-src 'none'",
    ].join('; '),
    'X-Content-Type-Options': 'nosniff',
    'X-Frame-Options': 'DENY',
    'Referrer-Policy': 'no-referrer',
    'Cross-Origin-Opener-Policy': 'same-origin',
    'Cross-Origin-Resource-Policy': 'same-origin',
    'Permissions-Policy': 'camera=(), microphone=(), geolocation=()',
  });
  next();
}

function requireLocalRequest(req, res, next) {
  const localPort = req.socket.localPort;
  const host = String(req.headers.host || '').toLowerCase();
  const allowedHosts = new Set([
    `127.0.0.1:${localPort}`,
    `localhost:${localPort}`,
    `[::1]:${localPort}`,
  ]);

  if (!allowedHosts.has(host)) {
    return res.status(403).json({ error: 'Forbidden' });
  }

  const origin = req.headers.origin;
  if (origin) {
    try {
      const parsed = new URL(origin);
      const originPort = Number(
        parsed.port || (parsed.protocol === 'https:' ? 443 : 80)
      );
      const allowedOriginHosts = new Set(['127.0.0.1', 'localhost', '[::1]']);
      if (
        !allowedOriginHosts.has(parsed.hostname.toLowerCase()) ||
        originPort !== localPort
      ) {
        return res.status(403).json({ error: 'Forbidden' });
      }
    } catch (err) {
      return res.status(403).json({ error: 'Forbidden' });
    }
  }

  next();
}

function createApp(store) {
  if (!store || typeof store.getState !== 'function') {
    throw new Error('createApp requires a TimerStore instance');
  }

  const app = express();
  app.disable('x-powered-by');
  app.use(setSecurityHeaders);
  app.use(requireLocalRequest);
  app.use(express.json({ limit: '10kb' }));

  app.get('/api/timer', (req, res) => {
    res.set('Cache-Control', 'no-store');
    res.json(store.getState());
  });

  app.post('/api/timer/:action', (req, res) => {
    const action = req.params.action;
    if (!ACTIONS.has(action)) {
      return res.status(404).json({ error: 'Unknown timer action' });
    }

    const state = store[action]();
    if (!state) {
      return res.status(409).json({
        error: 'Invalid timer state transition',
        state: store.getState(),
      });
    }

    res.set('Cache-Control', 'no-store');
    return res.json(state);
  });

  app.get('/api/health', (req, res) => {
    res.set('Cache-Control', 'no-store');
    res.json({ ok: true, serverTime: Date.now() });
  });

  app.use('/api', (req, res) => {
    res.status(404).json({ error: 'Not found' });
  });

  app.use(
    express.static(PUBLIC_DIR, {
      index: 'index.html',
      setHeaders(res, filePath) {
        if (/\.(html|js|css)$/.test(filePath)) {
          res.setHeader('Cache-Control', 'no-cache');
        }
      },
    })
  );

  app.use((req, res) => {
    res.status(404).send('Not found');
  });

  app.use((err, req, res, next) => {
    if (res.headersSent) return next(err);

    const status = Number(err.status || err.statusCode) || 500;
    if (status >= 500) console.error('Request failed:', err);

    res.status(status).json({
      error: status >= 500 ? 'Internal server error' : 'Invalid request',
    });
  });

  return app;
}

async function startServer({
  dataFile,
  port = 0,
  host = '127.0.0.1',
  expireCheckMs = DEFAULT_EXPIRE_CHECK_MS,
} = {}) {
  if (!dataFile) throw new Error('startServer requires a dataFile path');

  const store = new TimerStore(dataFile);
  const app = createApp(store);

  const server = await new Promise((resolve, reject) => {
    const instance = app.listen(port, host, () => resolve(instance));
    instance.once('error', reject);
  });

  server.on('error', (err) => {
    console.error('HTTP server error:', err.message);
  });

  const address = server.address();
  const actualPort = address && typeof address === 'object' ? address.port : port;
  const origin = `http://${host}:${actualPort}`;

  const expiryInterval = setInterval(() => {
    try {
      store.expireIfNeeded();
    } catch (err) {
      console.error('Expiration check failed:', err.message);
    }
  }, expireCheckMs);
  expiryInterval.unref();

  let closed = false;
  async function close() {
    if (closed) return;
    closed = true;
    clearInterval(expiryInterval);

    await new Promise((resolve) => {
      const finish = () => resolve();
      server.close(finish);
      if (typeof server.closeAllConnections === 'function') {
        server.closeAllConnections();
      }
      const timer = setTimeout(finish, 2000);
      timer.unref();
    });
  }

  return {
    app,
    server,
    store,
    host,
    port: actualPort,
    origin,
    url: `${origin}/`,
    close,
  };
}

if (require.main === module) {
  const dataFile = process.env.TIMER_DATA_FILE
    ? path.resolve(process.env.TIMER_DATA_FILE)
    : path.join(__dirname, '.data', 'timer-state.json');
  const port = Number(process.env.PORT || 3000);

  startServer({ dataFile, port, host: '127.0.0.1' })
    .then((handle) => {
      console.log(`Countdown timer running at ${handle.url}`);
      console.log(`Timer state file: ${dataFile}`);

      let shuttingDown = false;
      const shutdown = async () => {
        if (shuttingDown) return;
        shuttingDown = true;
        await handle.close();
        process.exit(0);
      };

      process.on('SIGINT', shutdown);
      process.on('SIGTERM', shutdown);
    })
    .catch((err) => {
      console.error('Failed to start server:', err);
      process.exit(1);
    });
}

module.exports = { createApp, startServer, DURATION_MS };
