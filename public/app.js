'use strict';

(() => {
  const POLL_INTERVAL_MS = 5000;
  const RENDER_INTERVAL_MS = 500;

  const els = {
    display: document.getElementById('timer-display'),
    statusRow: document.getElementById('status-row'),
    statusLabel: document.getElementById('status-label'),
    connectionMessage: document.getElementById('connection-message'),
    settingsToggle: document.getElementById('settings-toggle'),
    controls: document.getElementById('timer-controls'),
    start: document.getElementById('btn-start'),
    pause: document.getElementById('btn-pause'),
    resume: document.getElementById('btn-resume'),
    reset: document.getElementById('btn-reset'),
  };

  const STATUS_LABELS = {
    idle: 'Ready',
    running: 'Running',
    paused: 'Paused',
    completed: 'Completed',
  };

  let state = null;
  let clockOffset = 0;
  let pollTimer = null;
  let polling = false;
  let busy = false;
  let expiryCheckQueued = false;

  function remainingMs() {
    if (!state) return 24 * 60 * 60 * 1000;
    if (state.status === 'running' && state.expiresAt != null) {
      return Math.max(0, state.expiresAt - (Date.now() + clockOffset));
    }
    return Math.max(0, state.remainingMs);
  }

  function formatTime(ms) {
    const totalSeconds = Math.max(0, Math.ceil(ms / 1000));
    const hours = Math.floor(totalSeconds / 3600);
    const minutes = Math.floor((totalSeconds % 3600) / 60);
    const seconds = totalSeconds % 60;
    return [hours, minutes, seconds]
      .map((value) => String(value).padStart(2, '0'))
      .join(':');
  }

  function effectiveStatus() {
    if (state && state.status === 'running' && remainingMs() <= 0) {
      return 'completed';
    }
    return state ? state.status : 'idle';
  }

  function render() {
    const status = effectiveStatus();
    const remaining = remainingMs();

    els.display.textContent = formatTime(remaining);
    els.statusRow.hidden = status === 'idle';
    els.statusLabel.textContent = status === 'idle' ? '' : STATUS_LABELS[status];
    document.body.dataset.status = status;

    els.start.disabled = busy || status !== 'idle';
    els.pause.disabled = busy || status !== 'running';
    els.resume.disabled = busy || status !== 'paused';
    els.reset.disabled = busy;

    if (status === 'completed' && state && state.status === 'running' && !expiryCheckQueued) {
      expiryCheckQueued = true;
      poll();
    }
  }

  function applyState(next) {
    if (!next || typeof next.remainingMs !== 'number' || typeof next.serverTime !== 'number') {
      return;
    }

    state = next;
    clockOffset = next.serverTime - Date.now();

    if (next.status !== 'running' || next.remainingMs > 0) {
      expiryCheckQueued = false;
    }

    render();
  }

  function setConnectionLost(lost, message) {
    els.connectionMessage.hidden = !lost;
    if (lost) {
      els.connectionMessage.textContent = message || "Can't reach the server. Retrying…";
    }
  }

  function setBusy(value) {
    busy = value;
    render();
  }

  async function request(url, options = {}) {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 10000);
    try {
      return await fetch(url, { ...options, signal: controller.signal });
    } finally {
      clearTimeout(timeout);
    }
  }

  async function poll() {
    if (polling || document.hidden) return;
    polling = true;

    try {
      const response = await request('/api/timer', {
        headers: { Accept: 'application/json' },
        cache: 'no-store',
      });
      if (!response.ok) throw new Error('Request failed');
      applyState(await response.json());
      setConnectionLost(false);
    } catch (err) {
      setConnectionLost(true);
    } finally {
      polling = false;
      schedulePoll();
    }
  }

  function schedulePoll() {
    clearTimeout(pollTimer);
    if (!document.hidden) {
      pollTimer = setTimeout(poll, POLL_INTERVAL_MS);
    }
  }

  async function perform(action) {
    if (busy) return;
    setBusy(true);

    try {
      const response = await request(`/api/timer/${action}`, {
        method: 'POST',
        headers: { Accept: 'application/json' },
      });
      const data = await response.json().catch(() => null);

      if (data && data.state) {
        applyState(data.state);
      } else if (data) {
        applyState(data);
      }

      if (response.ok) {
        setConnectionLost(false);
      } else if (response.status === 409) {
        setConnectionLost(false);
      } else {
        setConnectionLost(true, 'Could not update the timer. Please try again.');
      }
    } catch (err) {
      setConnectionLost(true);
    } finally {
      setBusy(false);
      schedulePoll();
    }
  }

  function toggleControls() {
    const willOpen = els.controls.hidden;
    els.controls.hidden = !willOpen;
    els.settingsToggle.setAttribute('aria-expanded', String(willOpen));
    if (willOpen) {
      els.controls.querySelector('button:not(:disabled)')?.focus();
    }
  }

  els.settingsToggle.addEventListener('click', toggleControls);

  els.start.addEventListener('click', () => perform('start'));
  els.pause.addEventListener('click', () => perform('pause'));
  els.resume.addEventListener('click', () => perform('resume'));
  els.reset.addEventListener('click', () => perform('reset'));

  document.addEventListener('keydown', (event) => {
    if (event.key === 'Escape' && !els.controls.hidden) {
      els.controls.hidden = true;
      els.settingsToggle.setAttribute('aria-expanded', 'false');
      els.settingsToggle.focus();
    }
  });

  document.addEventListener('visibilitychange', () => {
    if (document.hidden) {
      clearTimeout(pollTimer);
    } else {
      render();
      poll();
    }
  });

  window.addEventListener('online', () => {
    setConnectionLost(false);
    poll();
  });

  if (window.desktop && typeof window.desktop.onPowerResume === 'function') {
    window.desktop.onPowerResume(() => {
      setConnectionLost(false);
      render();
      poll();
    });
  }

  render();
  setInterval(render, RENDER_INTERVAL_MS);
  poll();
})();
