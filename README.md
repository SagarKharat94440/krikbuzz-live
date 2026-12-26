# Krikbuzz Live

A mobile-first live cricket match centre built with React, Express, WebSockets and MongoDB. The `demo` match simulates a delivery about every 2.2 seconds and loops indefinitely.

## Run locally

Requirements: Node.js 20+ and npm. MongoDB is optional for a quick demo; without `MONGO_URI`, data is held in memory and resets when the server restarts.

```powershell
npm install
Copy-Item .env.example .env
npm run dev
```

Open [http://localhost:5173](http://localhost:5173). The API and WebSocket endpoint run on port 4000. To persist users, balls, predictions and chat, start MongoDB and configure `MONGO_URI` in `.env`. Set a unique `JWT_SECRET` before deployment.

## Production container

The Docker Compose setup starts the production app with persistent MongoDB storage and Redis enabled:

```powershell
$env:JWT_SECRET = "<a long random secret>"
docker compose up --build
```

Open [http://localhost:4000](http://localhost:4000). Set `GROQ_API_KEY` in the environment or `.env` to enable Groq commentary and AI moderation. Do not commit `.env`; the Docker build context excludes environment files. To exercise cross-instance Redis fan-out locally, also start the no-simulator secondary instance with `docker compose --profile realtime-test up --build -d`; it listens on port 4001. For a multi-instance deployment, use a load balancer that supports WebSocket upgrades, shared MongoDB/Redis services, and exactly one instance with the simulator enabled.

## Render deployment

`render.yaml` defines a Docker web service with a generated JWT secret and health check. Connect this repository as a Render Blueprint, then provide `MONGO_URI` (a reachable MongoDB deployment) and, to enable them, `GROQ_API_KEY` and `REDIS_URL` in Render's environment settings. Do not paste secrets into source control. The Blueprint defaults to Render's free plan to avoid unexpected charges; free web services can sleep, so switch to an always-on paid plan if the demo must simulate continuously. Render deployment also requires this project to be in a Git repository connected to your Render account.

To create an admin for the admin-only simulation endpoint, configure `ADMIN_EMAIL` and `ADMIN_PASSWORD` before starting the API. Fan signups cannot assign themselves an admin role.

For Redis fan-out across multiple API/WebSocket instances, configure `REDIS_URL` on each instance. Run the automatic demo simulator on exactly one instance; set `SIMULATOR_ENABLED=false` on the other instances. Redis pub/sub forwards ball, commentary, chat, correction, and innings events to fans connected to every instance. Without Redis, the realtime hub works in single-process mode.

## Test logins

There are no shared or hard-coded test credentials. Create a fan account with the signup form. To test admin-only controls, set `ADMIN_EMAIL` and `ADMIN_PASSWORD` in the deployment environment before first startup, then log in with that account. The application seeds it with the `admin` role; fan signup cannot grant admin privileges. Keep the admin password private and do not add real credentials to this repository.

## Features

Status: implemented locally and covered by the repository tests unless marked conditional or limited below. Production-only behavior still requires valid service credentials and a reachable database.

- Signup/login with bcrypt password hashes, expiring JWTs and server-enforced fan/admin roles.
- A sequenced ball feed, legal-ball scorecard and WebSocket delivery fan-out.
- Reconnect replay: clients pass their last sequence in `since`; the hub replays stored balls in order before flushing queued live events.
- One prediction per fan per over, locked when that over starts; exact predictions score 10 points and adjacent buckets score 3.
- Per-user chat rate limiting and moderation; abusive messages receive HTTP 422.
- Grounded scorecard Q&A; an optional Groq classifier maps questions to supported scorecard facts, and the server formats every answer directly from stored deliveries. Unsupported questions are declined. Optional Groq-backed one-line commentary and AI chat moderation are enabled with `GROQ_API_KEY`; delivery fan-out does not wait for the model.
- The default Groq model is `openai/gpt-oss-120b`; override it with `GROQ_MODEL` if needed.
- Mobile-first home dashboard with live-match overview, top performers, recent AI commentary, and quick navigation; responsive live feed, predictions, leaderboard, chat, and accessible keyboard-operated controls.
- The Live view shows only the current batting pair and two most-recent bowlers; the Scorecard tab has separate first- and second-innings selectors for full figures.
- Installable PWA: the service worker caches the app shell and static assets, while the client stores recent balls and the latest match metadata for an offline scorecard. Live updates resume from the last stored sequence when connectivity returns.
- Innings recap: when an innings ends, the server selects three highlights from verified scorecard facts; an available Groq model chooses which facts to feature without generating new statistics.
- Admin-only AI commentary switch: pauses/resumes provider-generated commentary for the match and syncs the setting to connected clients. Deterministic fallback commentary remains available when AI is disabled or unavailable.

## ODI simulator and scoreboards

The demo follows the simulator-enforced parts of the [ICC Men’s ODI Playing Conditions](https://images.icc-cricket.com/image/upload/prd/vsldugyo8ez8ezbaz9e6.pdf) and the [June 2025 ICC update](https://www.icc-cricket.com/news/several-changes-made-to-icc-playing-conditions):

- Toss winner/decision, two innings, a chase target, 50-over limit, and innings closure at 10 wickets or the over limit.
- Eleven-player batting orders, strike rotation, legal-ball counting, batter runs, wides, no-balls, byes, leg-byes, free hits, and dismissal eligibility.
- A deterministic five-bowler rotation prevents consecutive or over-quota assignments; legacy demo innings are normalized to this schedule on their next simulation tick.
- ODI powerplay metadata for overs 1–10, 11–40 and 41–50, proportionally adjusted for reduced-overs innings, plus alternating ball identifiers for the first 34 overs and one selected ball thereafter.
- A tied ODI starts a Super Over: the team that batted second in the match bats first, each side gets up to six legal balls and two wickets, and tied Super Overs repeat with the batting order alternating. Players dismissed in an earlier Super Over and bowlers used in the immediately previous Super Over are excluded from the next one.
- Second-innings results include wins, ties and the 20-over minimum for a result when the chase has not already ended. Weather/time exceptions that prevent a Super Over are not simulated.
- Both innings’ summaries, live batting/bowling scorecard, and latest commentary in the match scoreboard.

DRS and DLS depend on umpire, tracking, and weather decisions, so the demo never invents those inputs. An admin can submit a reviewed wicket decision or an official revised target/overs value through `POST /api/matches/:id/rules-events`. DRS accepts at most two unsuccessful reviews per team per innings; DLS values are applied as supplied and are not calculated by a DLS resource-table implementation.

This is a live simulator, not a complete match-official system: it does not model field placements, ball tracking, boundary-catch geometry, concussion substitutions, or every Law/competition-specific edge case.

## AI usage log

- **Provider/model:** Groq API, using `GROQ_MODEL` (default `openai/gpt-oss-120b`). AI features are optional and require `GROQ_API_KEY`.
- **Ball commentary:** asynchronously sends only delivery facts (batter, runs, extras, wicket, over and ball) and requests one short line. The feed is stored and broadcast first; provider latency does not block the live ball. The model prompt forbids adding facts; deterministic fallback commentary is used when no AI result is available. Admins can disable provider-generated commentary in the scoreboard.
- **Chat moderation:** sends the message text for an `ALLOW`/`BLOCK` decision. Local abuse-pattern checks run first; if Groq is unavailable, the local check is the fallback. The API blocks a message with HTTP 422 when moderation rejects it.
- **Ask the match:** Groq receives the question only to classify its intent. The server computes supported answers from stored match deliveries; the model does not generate score values. Unsupported questions are declined.
- **Innings highlights:** the server creates candidate statements from stored scorecard data and asks Groq only to select three candidate IDs. The server returns the original verified statements; it uses the first three facts if selection fails.
- **Data handling:** chat text and questions may be sent to Groq when the provider is configured. No authentication tokens or passwords are included in these prompts. Configure provider access and review its current data-handling terms before using real fan messages.

## API

- `GET /api/health`
- `POST /api/auth/signup` (`email`, `password`, `name`) / `POST /api/auth/login`
- `GET /api/matches`
- `GET /api/matches/:id/balls?since=<seq>`
- `GET /api/matches/:id/leaderboard`
- `POST /api/matches/:id/predictions` (`innings`, `over`, `bucket`)
- `GET /api/matches/:id/chat` / `POST /api/matches/:id/chat` (`text`)
- `POST /api/matches/:id/ask` (`question`)
- `POST /api/matches/:id/simulate` (admin only)
- `PATCH /api/matches/:id/ai-commentary` (`enabled`, admin only)
- `POST /api/matches/:id/rules-events` (admin-only `drs_review` / `dls_revision`)
- WebSocket `/ws?matchId=demo&since=<seq>`

`/api/health` returns `{ "status": "ok" }`. A ball event is JSON with `type: "ball"` and an increasing integer `seq`. Other event types include chat, over completion and asynchronous commentary updates.

## Scale notes

The hub supports Redis pub/sub for cross-instance delivery and uses MongoDB as the shared replay log when persistence is configured. Run multiple instances behind a load balancer with WebSocket upgrade support; keep the simulator enabled on one instance only. The first pressure points at very high fan counts are per-process socket memory, database reads/writes, and fan-out CPU; Redis-backed rate limiting and batch persistence would be the next steps.

## Verify

```powershell
npm test
npm run build
```
