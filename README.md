# 24 Hour Countdown

A standalone, offline 24-hour countdown timer for Windows. It runs as an Electron desktop app with a small Express server bound to `127.0.0.1`; the browser UI never talks to the internet. Timer state is stored locally in JSON, so the countdown survives closing the app, restarting the laptop, and sleeping or waking the machine.

The dark "Resurrect" design, timer behavior, and sponsor marquee are unchanged from the web version.

## How it works

- Electron starts Express on `127.0.0.1` using an ephemeral port (`port: 0`), then opens a `BrowserWindow` pointed at that local URL.
- The server remains the source of truth for timer state. The UI polls it and computes the display from `expiresAt` and the server clock; it never decrements a local counter.
- State is written to `timer-state.json` in Electron's per-user data directory using a temp file plus rename.
- While the timer is `running`, Electron uses `powerSaveBlocker.start('prevent-app-suspension')` to stop the system from sleeping. The blocker is released on pause, reset, completion, and quit.
- Only one instance of the app can run at a time.
- There is no MySQL, cloud service, account, sync, telemetry, or external API.

## Project structure

```
timer/
├── electron/
│   ├── main.js              # Window, server lifecycle, sleep prevention, security
│   └── preload.js           # Minimal power-resume bridge
├── public/
│   ├── index.html           # Timer, controls, sponsor marquee
│   ├── styles.css           # Dark Resurrect theme and marquee animation
│   ├── app.js               # Rendering, polling, controls, clock offset
│   └── assets/              # Background and sponsor images
├── test/
│   ├── timer-store.test.js  # State machine, persistence, corruption recovery
│   └── server.test.js       # HTTP API and restart persistence
├── timer-store.js           # JSON-backed timer state machine
├── server.js                # Express app and startServer()
├── package.json
└── .github/workflows/build-windows.yml
```

The original uploads (`background_image.jpg`, `sponsor1.png`, `sponsor2.jpeg`, `sponsor3.pdf`) remain in the project root. The app uses the browser-ready copies in `public/assets/`.

## Requirements

- End users: Windows 10 or 11, x64.
- Development: Node.js 20 or newer and npm.
- The Windows installer is built on GitHub Actions (`windows-latest`). Building it locally on macOS is not supported by this project's workflow.

## Development

Install dependencies:

```bash
npm install
```

Run the web version (useful for UI work):

```bash
npm start
```

Open <http://127.0.0.1:3000>. Web-mode state is stored in `.data/timer-state.json`.

Run the desktop app:

```bash
npm run electron
```

Run the automated tests:

```bash
npm test
```

The tests use Node's built-in test runner and temporary directories. They cover the timer state machine, invalid transitions, expiry, corrupt-file recovery, the HTTP API, security headers, and persistence across a server restart.

## Build the Windows installer

The workflow in `.github/workflows/build-windows.yml` runs on pushes to `main`, tags matching `v*`, and manual dispatch. It runs the tests, builds an NSIS installer for Windows x64, and uploads it as a workflow artifact.

1. Push the repository to GitHub.
2. Open **Actions → Build Windows installer → Run workflow** (or push to `main`).
3. Download `24-Hour-Countdown-Windows-x64` from the completed run.
4. Run `24-Hour-Countdown-Setup-<version>.exe` on the Windows laptop.

The installer is unsigned. Windows SmartScreen may show a warning until the app is code-signed; choose **More info → Run anyway** after verifying the download came from this repository.

To build locally on a Windows machine:

```bash
npm ci
npm test
npm run dist:win
```

The installer is written to `release/`.

## Where data lives

On Windows, the app stores state at:

```
%APPDATA%\24 Hour Countdown\timer-state.json
```

On macOS during development:

```
~/Library/Application Support/24 Hour Countdown/timer-state.json
```

The JSON file contains `status`, `durationMs`, `startedAt`, `expiresAt`, `remainingMs`, and `updatedAt`. Times are UTC epoch milliseconds. If the file is missing, it is created. If it is unreadable or corrupt, the app backs it up as `timer-state.json.corrupt-<timestamp>` and starts fresh in the ready state.

To start over manually, quit the app and delete `timer-state.json`. Uninstalling the app does not delete this file by default.

`TIMER_DATA_FILE` can override the state path for testing or advanced use.

## Timer behavior

- Starts at `24:00:00` in the `idle` state.
- Start only works from `idle`; pause only from `running`; resume only from `paused`; reset always returns to idle at `24:00:00`.
- A completed timer cannot be started or resumed. Reset is the only way back.
- Expiry is checked on startup, on every read/write, and every 15 seconds by the server.
- Remaining time is always computed from timestamps, so clock-based countdowns remain correct across app restarts and sleep/wake.
- The status badge is hidden in the ready state and shown for running, paused, and completed.
- The sponsor marquee is presentation-only and runs independently of timer state.

## API

The API is local-only and is used by the desktop UI.

| Method | Path                 | Description                              |
| ------ | -------------------- | ---------------------------------------- |
| GET    | `/api/timer`         | Current timer state and server time      |
| POST   | `/api/timer/start`   | Start a ready timer                      |
| POST   | `/api/timer/pause`   | Pause a running timer                    |
| POST   | `/api/timer/resume`  | Resume a paused timer                    |
| POST   | `/api/timer/reset`   | Restore 24:00:00 in the ready state      |
| GET    | `/api/health`        | Health check                             |

Invalid transitions return HTTP 409 with the current state. Unknown actions return 404.

## Security

- Express binds only to `127.0.0.1`, never to all interfaces.
- Requests must use a loopback `Host` header and, when present, a matching loopback `Origin`, which blocks DNS-rebinding and cross-site requests.
- `contextIsolation: true`, `nodeIntegration: false`, `sandbox: true`.
- The preload exposes only `onPowerResume(callback)`.
- Navigation is restricted to the app's own origin; new windows and webviews are denied.
- All permission requests are denied.
- Responses include a restrictive Content Security Policy and related security headers.
- The app loads no remote content and makes no external requests.

## Validation performed

- `npm test` passes (16 tests) on Node.js 26 / macOS. Coverage includes state transitions, expiry, persistence, corrupt-file recovery, the HTTP API, security headers, and cross-origin/host rejection.
- The Electron app was launched both from source and as a packaged macOS build. The UI loaded its local assets, start/pause/resume/reset worked, the state file was created, and sleep prevention was enabled only while the timer was running.
- Not yet performed: a full 24-hour run, real Windows sleep/wake, and installing/running the NSIS installer on Windows.

## Sleep, shutdown, and limitations

- Sleep prevention uses Electron's `prevent-app-suspension`, which prevents the system from sleeping while the timer runs but still allows the display to turn off.
- Windows can still sleep because of a closed lid, critical battery policy, or a forced sleep. The app cannot override those system policies. Because the timer uses wall-clock timestamps, the remaining time is still correct after wake.
- The countdown continues across app restarts and power loss as long as the state file is intact.
- A full 24-hour run and real Windows sleep/wake behavior were not physically tested in this repository. The automated tests cover state transitions, expiry, persistence, and corruption recovery.
- The Windows installer is built by the GitHub Actions workflow, not locally, and has not been installed on the target laptop from this development machine.

## Icon

The app currently uses Electron's default icon. To use a custom Windows icon, add a 256×256 `.ico` file at `build/icon.ico` and add `"icon": "build/icon.ico"` under `build.win` in `package.json` before rebuilding.

## Assets and sponsors

- Sponsor logos scroll left-to-right using a CSS transform over four identical groups, so the loop has no gap.
- To replace a sponsor, update the image in `public/assets/` and the matching `<img>` elements in `public/index.html` (four copies). Keep the `width`/`height` attributes in sync with the image's intrinsic size.
- The background and sponsors are presentation-only and do not affect timer state.
