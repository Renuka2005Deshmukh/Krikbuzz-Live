# Krikbuzz Live – Architecture

## High-level design

```text
React + Vite browser
  |-- HTTP JSON requests ----------------------> Express REST API
  |                                               |-- JWT / bcrypt auth
  |                                               |-- Predictions / leaderboard
  |                                               |-- Fan chat / Ask the Match
  |                                               |-- Gemini integration + fallback
  |                                               `-- MySQL connection pool
  |
  `-- WebSocket /ws/match/demo <--------------> WebSocket hub
                                                  ^
                                                  |
                                         3-second ball simulator
                                                  |
                                                  `----> MySQL
```

## Data model
- `users`: account identity, password hash and accumulated points.
- `matches`: current demo match score and globally increasing ball sequence.
- `balls`: immutable ball events with unique `(match_id, seq_no)`.
- `predictions`: a user's predicted outcome for the next sequence and awarded points after resolution.
- `chat_messages`: persisted fan messages and moderation flag.

## Live update flow
1. Backend simulator wakes every three seconds.
2. It reads the demo match, generates a synthetic outcome and commentary.
3. It inserts a row into `balls` and updates the aggregate score in `matches`.
4. It resolves predictions targeting that sequence and updates user points.
5. It broadcasts a `BALL_UPDATE` JSON event to connected WebSocket clients.
6. The React client updates the scoreboard and ball feed without a page refresh.

## Reconnect / catch-up
The browser tracks the last received sequence. After a WebSocket reconnect it requests `GET /api/matches/demo/balls?sinceSeq=<last sequence>` and merges missed events into the feed. Ball sequence numbers are not reset between demo innings, avoiding collisions with the database unique key and preserving catch-up ordering.

## AI integration
`llm.js` calls Gemini when `GEMINI_API_KEY` is configured. The backend keeps the key private. If Gemini is unavailable, the app returns fallback commentary/answers and applies a basic keyword-based moderation fallback. The fallback is not equivalent to a full LLM moderation model.

## Security considerations for a real deployment
- Keep JWT secret, MySQL password and Gemini key on the backend only.
- Enforce HTTPS/WSS and restrict CORS to the deployed frontend origin.
- Add rate limits to auth, chat, prediction and AI endpoints.
- Validate/sanitize all input and add stronger moderation and abuse reporting.
- Add structured logs, health monitoring, backups and automated integration tests.
