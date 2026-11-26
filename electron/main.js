'use strict';

const path = require('path');
const {
  app,
  BrowserWindow,
  dialog,
  powerMonitor,
  powerSaveBlocker,
  session,
} = require('electron');
const { startServer } = require('../server');

app.setName('24 Hour Countdown');
if (process.platform === 'win32') {
  app.setAppUserModelId('com.athulmr4.countdown24');
}

let mainWindow = null;
let serverHandle = null;
let blockerId = null;
let powerResumeHandler = null;
let cleanupStarted = false;
let cleanupFinished = false;

const hasSingleInstanceLock = app.requestSingleInstanceLock();

if (!hasSingleInstanceLock) {
  app.quit();
} else {
  app.on('second-instance', () => {
    if (!mainWindow || mainWindow.isDestroyed()) return;
    if (mainWindow.isMinimized()) mainWindow.restore();
    mainWindow.show();
    mainWindow.focus();
  });

  app.whenReady().then(bootstrap).catch(handleFatalError);
  app.on('window-all-closed', () => app.quit());
  app.on('before-quit', handleBeforeQuit);
}

async function bootstrap() {
  const dataFile = process.env.TIMER_DATA_FILE
    ? path.resolve(process.env.TIMER_DATA_FILE)
    : path.join(app.getPath('userData'), 'timer-state.json');

  serverHandle = await startServer({
    dataFile,
    port: 0,
    host: '127.0.0.1',
  });

  session.defaultSession.setPermissionRequestHandler((webContents, permission, callback) => {
    callback(false);
  });
  session.defaultSession.setPermissionCheckHandler(() => false);

  serverHandle.store.on('change', (state) => applyPowerState(state.status));
  applyPowerState(serverHandle.store.getState().status);

  powerResumeHandler = () => {
    if (!mainWindow || mainWindow.isDestroyed()) return;
    mainWindow.webContents.send('power-resume');
  };
  powerMonitor.on('resume', powerResumeHandler);

  createWindow(serverHandle.url, serverHandle.origin);

  console.log(`[desktop] Timer service listening at ${serverHandle.origin}`);
  console.log(`[desktop] Timer state file: ${dataFile}`);
}

function createWindow(url, origin) {
  mainWindow = new BrowserWindow({
    width: 1200,
    height: 800,
    minWidth: 800,
    minHeight: 600,
    show: false,
    backgroundColor: '#05060a',
    title: '24 Hour Countdown',
    autoHideMenuBar: true,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      webSecurity: true,
      allowRunningInsecureContent: false,
      spellcheck: false,
      devTools: !app.isPackaged,
    },
  });

  const isAppUrl = (target) => {
    try {
      return new URL(target).origin === origin;
    } catch (err) {
      return false;
    }
  };

  mainWindow.webContents.on('will-navigate', (event, target) => {
    if (!isAppUrl(target)) event.preventDefault();
  });
  mainWindow.webContents.on('will-redirect', (event, target) => {
    if (!isAppUrl(target)) event.preventDefault();
  });
  mainWindow.webContents.on('will-attach-webview', (event) => {
    event.preventDefault();
  });
  mainWindow.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));

  mainWindow.once('ready-to-show', () => {
    if (!mainWindow || mainWindow.isDestroyed()) return;
    mainWindow.show();
  });

  mainWindow.on('closed', () => {
    mainWindow = null;
  });

  mainWindow.loadURL(url).catch((err) => {
    dialog.showErrorBox(
      '24 Hour Countdown',
      `The timer window could not be loaded.\n\n${err.message}`
    );
    app.quit();
  });
}

function applyPowerState(status) {
  const shouldPreventSuspension = status === 'running';

  if (shouldPreventSuspension) {
    if (blockerId === null || !powerSaveBlocker.isStarted(blockerId)) {
      try {
        blockerId = powerSaveBlocker.start('prevent-app-suspension');
        console.log('[desktop] Sleep prevention enabled while the timer is running.');
      } catch (err) {
        blockerId = null;
        console.error('[desktop] Could not enable sleep prevention:', err.message);
      }
    }
    return;
  }

  if (blockerId !== null) {
    try {
      if (powerSaveBlocker.isStarted(blockerId)) {
        powerSaveBlocker.stop(blockerId);
      }
      console.log('[desktop] Sleep prevention released.');
    } catch (err) {
      console.error('[desktop] Could not release sleep prevention:', err.message);
    } finally {
      blockerId = null;
    }
  }
}

function handleBeforeQuit(event) {
  if (cleanupFinished) return;

  event.preventDefault();
  if (cleanupStarted) return;
  cleanupStarted = true;

  cleanup()
    .catch((err) => {
      console.error('[desktop] Cleanup failed:', err);
    })
    .finally(() => {
      cleanupFinished = true;
      app.quit();
    });
}

async function cleanup() {
  if (powerResumeHandler) {
    powerMonitor.removeListener('resume', powerResumeHandler);
    powerResumeHandler = null;
  }

  applyPowerState('idle');

  if (serverHandle) {
    const handle = serverHandle;
    serverHandle = null;
    try {
      handle.store.removeAllListeners();
      await handle.close();
    } catch (err) {
      console.error('[desktop] Could not close the timer service cleanly:', err.message);
    }
  }
}

function handleFatalError(err) {
  console.error('[desktop] Startup failed:', err);
  dialog.showErrorBox(
    '24 Hour Countdown',
    `The timer could not start.\n\n${err.message}`
  );
  app.quit();
}
