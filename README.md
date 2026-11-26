# 24 Hour Countdown

A lightweight, server-authoritative 24-hour countdown timer. The browser only displays time; all state and restrictions live in MySQL and are enforced by the Node.js server. Closing the laptop, sleeping the device, refreshing, or switching devices never interrupts the countdown.

## Project structure

```
timer/
├── db.js               # MySQL pool, database/table bootstrap
├── server.js           # Express app, timer state machine, expiration job
├── package.json
├── .env.example
├── .gitignore
└── public/
    ├── index.html      # Timer, controls, sponsor marquee
    ├── styles.css      # Dark Resurrect theme, responsive layout, CSS marquee
    ├── app.js          # Rendering, polling, controls, clock-offset handling
    └── assets/
        ├── background.jpg   # Resurrect background (title-safe layout)
        ├── sponsor1.png     # Campco (trimmed, transparent)
        ├── sponsor2.jpeg    # Ethnotech Academy
        └── sponsor3.png     # Buddha's Skill Academy (converted from PDF, trimmed)
```

The original uploaded files (`background_image.jpg`, `sponsor1.png`, `sponsor2.jpeg`, `sponsor3.pdf`) are kept in the project root untouched. The browser-ready copies live in `public/assets/`.

## Background and sponsor assets

- The background uses `background-size: cover` on landscape screens, with the timer placed below the "Resurrect" title so nothing overlaps it. On portrait screens the image is scaled to 180% width and faded into the page background, keeping the full title visible with the gear icon moved below it.
- Sponsor logos scroll continuously from left to right using a single CSS `transform` animation. The sequence is rendered in four identical groups and the track translates by exactly one group width, so the strip remains fully covered at every point in the loop, including the reset. The animation is independent of timer state.
- Sponsor images sit on light cards. Original aspect ratios are preserved with `object-fit: contain`; no stretching.
- To replace a sponsor, drop a new image into `public/assets/` and update the matching `<img>` in `public/index.html` (four copies, since the strip is rendered four times). Keep the `width`/`height` attributes in sync with the file's intrinsic size.
- Sponsor 3 arrived as a PDF; it was rendered to PNG, trimmed to its content, and saved as `public/assets/sponsor3.png`. Sponsor 1's transparent margins were trimmed. Sponsor 2 was copied as-is because its near-white background matches the sponsor card.

## Technologies

- Node.js 18+ and Express 5
- MySQL 8+ (`mysql2`), InnoDB
- Vanilla HTML, CSS, and JavaScript
- No frontend build step, no frameworks, no WebSockets, no external APIs

## Run locally

Prerequisites: Node.js 18+ and a running MySQL server.

1. Install dependencies:

   ```bash
   npm install
   ```

2. Configure the database connection:

   ```bash
   cp .env.example .env
   ```

   Edit `.env` if your MySQL credentials differ.

3. Start the app:

   ```bash
   npm start
   ```

4. Open <http://localhost:3000>.

The app creates the `countdown_timer` database, the `timer_state` table, and the single timer row automatically on first start. The database user needs permission to create a database; alternatively, create the database in advance and it will only create the table.

For development with auto-restart: `npm run dev`.

## Environment variables

| Variable      | Default           | Purpose                          |
| ------------- | ----------------- | -------------------------------- |
| `PORT`        | `3000`            | HTTP port                        |
| `DB_HOST`     | `127.0.0.1`       | MySQL host                       |
| `DB_PORT`     | `3306`            | MySQL port                       |
| `DB_USER`     | `root`            | MySQL user                       |
| `DB_PASSWORD` | empty             | MySQL password                   |
| `DB_NAME`     | `countdown_timer` | Database name (letters, digits, underscores) |

## How the timer works

- One row in `timer_state` (`id = 1`) holds `status`, `duration_ms`, `started_at_ms`, `expires_at_ms`, and `remaining_ms`. Times are stored as UTC epoch milliseconds, so server timezone settings do not matter.
- `GET /api/timer` returns the state plus the server's current time. For a running timer, remaining time is computed as `expires_at_ms - server_now`.
- Start, pause, resume, and reset are atomic, row-locked transactions. Invalid transitions return HTTP 409 and the current state, so two devices cannot start, pause, or resume the same timer twice.
- A server-side check every 15 seconds marks expired timers as `completed`. The same check runs on startup and on every read/write, so expiry is correct even if the server was restarted.
- The browser recomputes the display from `expires_at_ms` and a server-clock offset; it never decrements a counter. It refreshes every 500 ms for smooth display and polls the server every 5 seconds for synchronization. Polling pauses while the tab is hidden and refreshes immediately when the tab becomes visible again.
- The timer cannot be started from `paused` (use Resume) or `completed` (Start is rejected). Reset returns to a ready 24:00:00 state without starting.
- There is no heading above the timer; the "Resurrect" title comes from the background. The status badge is hidden in the ready state and appears only while running, paused, or completed.

### API

| Method | Path                 | Description                              |
| ------ | -------------------- | ---------------------------------------- |
| GET    | `/api/timer`         | Current timer state                      |
| POST   | `/api/timer/start`   | Start a ready timer                      |
| POST   | `/api/timer/pause`   | Pause a running timer                    |
| POST   | `/api/timer/resume`  | Resume a paused timer                    |
| POST   | `/api/timer/reset`   | Restore 24:00:00 in the ready state      |
| GET    | `/api/health`        | Health check with database verification  |

## Testing performed

Verified against a local MySQL instance and headless Chrome:

- Initial 24:00:00 display with no heading and no ready badge, controls hidden by default, gear toggles them
- Background title stays clear of the timer and gear on desktop, portrait, small-phone, and landscape-phone viewports
- All three sponsor logos load, the four-group marquee loops left-to-right without gaps across multiple full cycles, and it keeps running through start, pause, reset, and completion
- Start, pause (frozen), resume, reset
- Refresh and new-tab restore the correct remaining time
- Two tabs: pause/resume/reset propagate through polling
- Concurrent start requests: exactly one succeeds, the rest receive 409
- Forced expiry displays 00:00:00 / Completed; start and resume are rejected
- Scheduled expiration marks the row completed without any client requests
- Server restart preserves state and the countdown continues
- Sponsor strip remains animated and independent of timer state
- No browser console errors

## Deployment

Any Node.js host with a MySQL database works (Render, Railway, Fly.io, a VPS, etc.).

1. Provision a MySQL database and note its host, port, user, password, and database name.
2. Set the environment variables from the table above (`DB_NAME` may be pre-created; otherwise grant the user database-creation rights).
3. Deploy the repository with build command `npm install` and start command `npm start`.
4. Expose the service over HTTPS. Express serves both the API and the static frontend, so no separate frontend deployment is needed.
5. Ensure only one shared timer is intended: the app has no login and is designed for a single account/timer.

MySQL connections use a pool of 5 per server instance. If you run multiple app instances behind a load balancer, the timer still works because all writes are atomic in the shared database and expiration checks are idempotent.

## Notes

- Reset is the only way to return a completed timer to 24:00:00. It never starts the timer automatically; Start must be pressed explicitly.
- The timer remains the visual focus; the background and sponsors are presentation-only and do not affect timer state.
