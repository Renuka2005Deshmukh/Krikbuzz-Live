# Krikbuzz Live – Real-time Cricket Match Centre with AI

A mobile-first full-stack cricket demo built for the AccioJob India AI Open Round 2 problem statement. It includes a live demo match, ball-by-ball feed, JWT authentication, next-ball predictions, leaderboard, fan chat, AI-assisted commentary/moderation, Ask the Match, and WebSocket updates.

> Important: this is a development project bundle based on the frontend/backend starter files supplied for this conversation. Before submitting, run every test in this README, configure your own secrets, deploy it, and verify the live URL. AI features use deterministic fallback responses when `GEMINI_API_KEY` is not configured.

## Stack
- Frontend: React 18 + Vite
- Backend: Node.js + Express
- Realtime: WebSocket (`ws`)
- Database: MySQL 8+
- Authentication: bcrypt + JWT
- AI: Gemini API (optional; fallback responses are provided)

## Project structure

```text
krikbuzz-live/
  backend/
    auth.js
    db.js
    llm.js
    package.json
    schema.sql
    server.js
  frontend/
    index.html
    package.json
    src/App.jsx
    src/App.css
    src/main.jsx
  .env.example
  .gitignore
  README.md
  ARCHITECTURE.md
```

## Requirements
- Node.js 18 or later (Node 20 LTS recommended)
- MySQL 8 or later and MySQL Workbench
- npm

## 1. Create the database
1. Open MySQL Workbench and connect to your local MySQL instance.
2. Open `backend/schema.sql` and execute the complete file.
3. Confirm that schema `krikbuzz_live` exists and that it contains `users`, `matches`, `balls`, `predictions`, and `chat_messages`.
4. Confirm the demo match:

```sql
USE krikbuzz_live;
SELECT * FROM matches WHERE id = 'demo';
```

The SQL script inserts `INDIA vs AUSTRALIA` if it does not already exist.

## 2. Configure and start the backend (Windows PowerShell)
Open a terminal in the `backend` directory:

```powershell
npm install
Copy-Item ..\.env.example .env
```

Edit `backend/.env` and set your actual MySQL password. Do not commit `.env` or share your database password/API key.

```env
PORT=8080
MYSQL_HOST=localhost
MYSQL_PORT=3306
MYSQL_USER=root
MYSQL_PASSWORD=YOUR_MYSQL_PASSWORD
MYSQL_DATABASE=krikbuzz_live
JWT_SECRET=replace_with_a_long_random_secret
GEMINI_API_KEY=
```

Start the API:

```powershell
npm start
```

Check the health endpoint in a browser: `http://localhost:8080/api/health`.

## 3. Start the frontend
Open a second terminal in the `frontend` directory:

```powershell
npm install
npm run dev
```

Open the Vite URL printed in the terminal, usually `http://localhost:5173`.

The frontend defaults to `http://localhost:8080` for API calls and `ws://localhost:8080/ws/match/demo` for WebSocket updates.

## 4. Test the features
- Register a new user, then log in.
- Confirm the scoreboard changes as the simulator creates a ball every 3 seconds.
- Confirm ball-by-ball commentary appears.
- Make a prediction while logged in. The next simulated ball resolves it; exact predictions earn points.
- Send a fan-chat message while logged in.
- Ask a match question in the Ask the Match panel.
- Check the leaderboard.
- Inspect persistent data in MySQL:

```sql
USE krikbuzz_live;
SELECT * FROM users;
SELECT * FROM matches;
SELECT * FROM balls ORDER BY seq_no DESC LIMIT 20;
SELECT * FROM predictions ORDER BY id DESC LIMIT 20;
SELECT * FROM chat_messages ORDER BY id DESC LIMIT 20;
```

## API overview
- `GET /api/health`
- `POST /api/auth/register`
- `POST /api/auth/login`
- `GET /api/matches/demo`
- `GET /api/matches/demo/balls?sinceSeq=0`
- `POST /api/matches/demo/predictions` (Bearer token required)
- `GET /api/leaderboard`
- `GET /api/matches/demo/chat`
- `POST /api/matches/demo/chat` (Bearer token required)
- `POST /api/matches/demo/ask`
- WebSocket: `/ws/match/demo`

## Before public deployment / submission
1. Use a managed MySQL instance and import `backend/schema.sql`.
2. Deploy the backend to a Node.js host that supports long-lived WebSocket connections.
3. Set all backend environment variables in the host dashboard; never put secrets in frontend variables.
4. Deploy the frontend to a static/Vite host and set `VITE_API_URL` and `VITE_WS_URL` to the deployed backend URLs (`https://` and `wss://`).
5. Restrict backend CORS to your deployed frontend origin instead of leaving it open.
6. Test signup, login, ball updates, reconnect/catch-up, predictions, chat, AI and database persistence from a separate browser/device.
7. Keep the deployed services running through the required evaluation period.

## Known limitations to validate and improve
- The simulator generates synthetic demo cricket outcomes; it is not an official live-score data feed.
- Gemini is optional. Without a valid key, commentary and Ask the Match use fallback text and chat moderation uses a basic keyword fallback.
- This starter is not a production-hardened service: add rate limiting, stricter validation, secure CORS configuration, monitoring, abuse controls and automated tests before real public use.
- The demo match rolls its score/innings after 120 balls or 10 wickets while retaining a monotonically increasing sequence number for storage and reconnect tracking.

## Submission integrity
Understand and be able to explain the code. Update this documentation with your own deployed URLs, screenshots, implementation decisions and test results. Do not claim a feature works until you have verified it.
