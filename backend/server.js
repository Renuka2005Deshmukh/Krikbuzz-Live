const http = require('http');
const crypto = require('crypto');
const express = require('express');
const cors = require('cors');
const bcrypt = require('bcryptjs');
const { WebSocketServer } = require('ws');
require('dotenv').config();

const pool = require('./db');
const { signToken, authMiddleware } = require('./auth');
const { generateCommentary, moderateChat, askMatch } = require('./llm');

const app = express();
app.use(cors());
app.use(express.json());

const server = http.createServer(app);
const wss = new WebSocketServer({ server, path: '/ws/match/demo' });

app.get('/api/health', async (_req, res) => {
  try { await pool.query('SELECT 1'); res.json({ ok: true, service: 'krikbuzz-backend' }); }
  catch (error) { res.status(503).json({ ok: false, error: 'Database unavailable' }); }
});

function broadcast(payload) {
  const msg = JSON.stringify(payload);
  wss.clients.forEach(client => {
    if (client.readyState === 1) client.send(msg);
  });
}

// --- Auth ---
app.post('/api/auth/register', async (req, res) => {
  const { username, email, password } = req.body || {};
  if (!username || !email || !password) {
    return res.status(400).json({ error: 'username, email, password required' });
  }
  const id = crypto.randomUUID();
  const hash = await bcrypt.hash(password, 10);
  try {
    await pool.query(
      'INSERT INTO users (id, username, email, password_hash) VALUES (?, ?, ?, ?)',
      [id, username, email, hash]
    );
    const token = signToken({ id, username });
    res.status(201).json({ token, user: { id, username, total_points: 0 } });
  } catch (e) {
    res.status(409).json({ error: 'User already exists' });
  }
});

app.post('/api/auth/login', async (req, res) => {
  const { email, password } = req.body || {};
  const [rows] = await pool.query('SELECT * FROM users WHERE email = ?', [email]);
  const user = rows[0];
  if (!user || !(await bcrypt.compare(password, user.password_hash))) {
    return res.status(401).json({ error: 'Invalid credentials' });
  }
  const token = signToken(user);
  res.json({
    token,
    user: { id: user.id, username: user.username, total_points: user.total_points }
  });
});

// --- Match & Catch-up ---
app.get('/api/matches/demo', async (req, res) => {
  const [mRows] = await pool.query('SELECT * FROM matches WHERE id = "demo"');
  const [bRows] = await pool.query(
    'SELECT * FROM balls WHERE match_id = "demo" ORDER BY seq_no DESC LIMIT 15'
  );
  res.json({ match: mRows[0], balls: bRows });
});

app.get('/api/matches/demo/balls', async (req, res) => {
  const sinceSeq = Number(req.query.sinceSeq || 0);
  const [rows] = await pool.query(
    'SELECT * FROM balls WHERE match_id = "demo" AND seq_no > ? ORDER BY seq_no ASC',
    [sinceSeq]
  );
  res.json({ balls: rows });
});

// --- Predictions & Leaderboard ---
app.post('/api/matches/demo/predictions', authMiddleware, async (req, res) => {
  const { predictedOutcome } = req.body || {};
  const valid = ['0', '1', '2', '4', '6', 'WICKET'];
  if (!valid.includes(String(predictedOutcome))) {
    return res.status(400).json({ error: 'Invalid outcome' });
  }
  const [mRows] = await pool.query('SELECT current_seq FROM matches WHERE id = "demo"');
  const targetSeq = (mRows[0]?.current_seq || 0) + 1;

  await pool.query(
    'INSERT INTO predictions (user_id, match_id, target_seq, predicted_outcome) VALUES (?, "demo", ?, ?)',
    [req.user.userId, targetSeq, String(predictedOutcome)]
  );
  res.status(201).json({ targetSeq, predictedOutcome });
});

app.get('/api/leaderboard', async (req, res) => {
  const [rows] = await pool.query(
    'SELECT id, username, total_points FROM users ORDER BY total_points DESC LIMIT 20'
  );
  res.json({ leaderboard: rows });
});

// --- Chat ---
app.get('/api/matches/demo/chat', async (req, res) => {
  const [rows] = await pool.query(
    'SELECT id, username, message, created_at FROM chat_messages WHERE match_id = "demo" AND is_flagged = FALSE ORDER BY id DESC LIMIT 50'
  );
  res.json({ messages: rows.reverse() });
});

app.post('/api/matches/demo/chat', authMiddleware, async (req, res) => {
  const { message } = req.body || {};
  if (!message || !message.trim()) return res.status(400).json({ error: 'Empty message' });

  const flagged = await moderateChat(message.trim());
  const [result] = await pool.query(
    'INSERT INTO chat_messages (match_id, user_id, username, message, is_flagged) VALUES ("demo", ?, ?, ?, ?)',
    [req.user.userId, req.user.username, message.trim(), flagged]
  );

  if (flagged) {
    return res.status(202).json({ flagged: true, message: 'Message held by AI moderation' });
  }

  const payload = {
    type: 'CHAT_MESSAGE',
    id: result.insertId,
    username: req.user.username,
    message: message.trim()
  };
  broadcast(payload);
  res.status(201).json(payload);
});

// --- Ask the match ---
app.post('/api/matches/demo/ask', async (req, res) => {
  const { question } = req.body || {};
  if (!question) return res.status(400).json({ error: 'question required' });

  const [mRows] = await pool.query('SELECT * FROM matches WHERE id = "demo"');
  const [bRows] = await pool.query(
    'SELECT * FROM balls WHERE match_id = "demo" ORDER BY seq_no DESC LIMIT 10'
  );
  const answer = await askMatch({ question, match: mRows[0], recentBalls: bRows });
  res.json({ answer });
});

// --- Ball Simulator (every 3s, looping forever) ---
const outcomes = [
  { runs: 0, wicket: false },
  { runs: 1, wicket: false },
  { runs: 1, wicket: false },
  { runs: 2, wicket: false },
  { runs: 4, wicket: false },
  { runs: 6, wicket: false },
  { runs: 0, wicket: true }
];

let simLock = false;

async function simulateBall() {
  if (simLock) return;
  simLock = true;
  try {
    const [rows] = await pool.query('SELECT * FROM matches WHERE id = "demo"');
    let match = rows[0];
    if (!match) return;

    // Keep seq_no globally increasing so the UNIQUE(match_id, seq_no) key
    // never collides after an innings/120-ball demo cycle.
    const newInnings = match.wickets >= 10 || match.current_seq % 120 === 0;
    if (newInnings && match.current_seq > 0) {
      await pool.query('UPDATE matches SET runs = 0, wickets = 0 WHERE id = ?', ['demo']);
      match = { ...match, runs: 0, wickets: 0 };
    }

    const pick = outcomes[Math.floor(Math.random() * outcomes.length)];
    const seqNo = match.current_seq + 1;
    const inningsSeq = ((seqNo - 1) % 120) + 1;
    const overLabel = `${Math.floor((inningsSeq - 1) / 6)}.${((inningsSeq - 1) % 6) + 1}`;
    const totalRuns = match.runs + (pick.wicket ? 0 : pick.runs);
    const totalWickets = match.wickets + (pick.wicket ? 1 : 0);

    const commentary = await generateCommentary({
      overLabel,
      runsScored: pick.runs,
      isWicket: pick.wicket,
      totalRuns,
      totalWickets
    });

    await pool.query(
      'INSERT INTO balls (match_id, seq_no, over_label, runs_scored, is_wicket, commentary) VALUES ("demo", ?, ?, ?, ?, ?)',
      [seqNo, overLabel, pick.runs, pick.wicket, commentary]
    );
    await pool.query(
      'UPDATE matches SET runs = ?, wickets = ?, current_seq = ? WHERE id = "demo"',
      [totalRuns, totalWickets, seqNo]
    );

    // Resolve predictions for this ball
    const actual = pick.wicket ? 'WICKET' : String(pick.runs);
    const [preds] = await pool.query(
      'SELECT id, user_id, predicted_outcome FROM predictions WHERE match_id = "demo" AND target_seq = ? AND is_resolved = FALSE',
      [seqNo]
    );
    for (const p of preds) {
      const pts = p.predicted_outcome === actual ? (pick.wicket ? 25 : 10) : 0;
      await pool.query(
        'UPDATE predictions SET is_resolved = TRUE, points_awarded = ? WHERE id = ?',
        [pts, p.id]
      );
      if (pts > 0) {
        await pool.query(
          'UPDATE users SET total_points = total_points + ? WHERE id = ?',
          [pts, p.user_id]
        );
      }
    }

    broadcast({
      type: 'BALL_UPDATE',
      matchId: 'demo',
      seqNo,
      overLabel,
      runsScored: pick.runs,
      isWicket: pick.wicket,
      totalRuns,
      totalWickets,
      commentary
    });
  } catch (err) {
    console.error('Simulator error:', err.message);
  } finally {
    simLock = false;
  }
}

setInterval(simulateBall, 3000);

const PORT = Number(process.env.PORT || 8080);
server.listen(PORT, () => console.log(`Krikbuzz backend running on :${PORT}`));

