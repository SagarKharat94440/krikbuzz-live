# Krikbuzz Live architecture

## System diagram

```mermaid
flowchart LR
  Fan[Fan or admin browser<br/>React PWA] -->|HTTPS REST| API[Express API]
  Fan <-->|WebSocket /ws| Hub[WebSocket hub]
  API --> Auth[JWT auth and role checks]
  API --> DB[(MongoDB<br/>users, matches, balls, predictions, chat, rule events)]
  Sim[Demo ball simulator] -->|persist first| DB
  Sim -->|ball event immediately| Hub
  Hub -->|replay by since seq| DB
  Sim -.->|async prompts| Groq[Optional Groq API]
  API -.->|moderation and intent classification| Groq
  API -->|broadcast chat and settings| Hub
  Hub <-->|optional pub/sub| Redis[(Redis)]
  Redis -.->|other API instances| Hub
```

## Components and request flow

- **React/Vite client:** mobile-first match centre, scorecard, predictions, leaderboard, chat, Ask the match, and installable offline app shell. It restores cached scorecard data offline and reconnects to `/ws` using its last received sequence.
- **Express API:** serves the REST contract, validates request data, enforces bearer-token roles, and uses the storage/domain helpers for match data and scoring.
- **Simulator:** runs on one configured instance and creates the always-live `demo` ODI. It persists each numbered ball before broadcasting it. AI commentary is requested asynchronously so the delivery event does not wait on the provider.
- **WebSocket hub:** serves `/ws?matchId=<id>&since=<seq>`. It loads missing balls from persistence, sends them in sequence order, queues live events while replay is happening, and then switches the connection to live delivery.
- **MongoDB:** durable storage when `MONGO_URI` is set. Without it, the development adapter stores data in process memory; this is not durable and is not suitable for a restart or multiple app instances.
- **Redis:** optional pub/sub relay for broadcasts between app instances. All instances share MongoDB; only one should run the simulator to avoid duplicate deliveries.
- **Groq:** optional AI provider. Missing or unavailable provider configuration must not block ball delivery; features use deterministic/local fallbacks where available.

## Data model

```mermaid
erDiagram
  USER ||--o{ PREDICTION : makes
  USER ||--o{ CHAT_MESSAGE : writes
  MATCH ||--o{ BALL : contains
  MATCH ||--o{ PREDICTION : receives
  MATCH ||--o{ CHAT_MESSAGE : contains
  MATCH ||--o{ RULE_EVENT : records
  USER {
    string id
    string email
    string name
    string passwordHash
    string role
  }
  MATCH {
    string id
    int innings
    int target
    int oversLimit
    int wicketsLimit
    int superOverNumber
    boolean aiCommentaryEnabled
  }
  BALL {
    string matchId
    int seq
    int innings
    int over
    int ball
    int runs
    int extras
    boolean legal
    boolean wicket
    string commentary
  }
  PREDICTION {
    string matchId
    string userId
    int innings
    int over
    string bucket
    int points
    boolean scored
  }
  CHAT_MESSAGE {
    string matchId
    string userId
    string text
    date timestamp
  }
  RULE_EVENT {
    string matchId
    int innings
    string type
    string outcome
    object details
  }
```

MongoDB has a unique `(matchId, seq)` index for ball ordering and a unique `(matchId, userId, innings, over)` index to prevent duplicate predictions. Prediction scoring, scorecard totals, and Ask the match answers are derived from persisted delivery facts rather than model-generated statistics.

## Trade-offs and limitations

- A single simulator avoids duplicate demo balls. If it stops, the demo pauses; instances without simulator ownership remain realtime subscribers.
- Redis pub/sub distributes live events but is not the event store. MongoDB remains the source for replay and durable match history.
- The in-memory adapter simplifies local startup but loses state on restart and cannot coordinate multiple processes.
- AI is optional and external. Commentary is asynchronous; moderation has a local pattern fallback; Q&A answers are computed by the server from the database after optional intent classification.
- This is a simulated ODI and not an umpire system. DLS inputs are manually supplied, not calculated from the official resource tables, and some competition-specific rules and edge cases are outside scope. See the simulator limitations in [README.md](./README.md).
- Render's free web service may sleep when idle. Use a suitable always-on hosting plan if continuous simulation is a submission requirement.
