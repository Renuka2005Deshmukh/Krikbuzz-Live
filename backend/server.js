
const http = require('http');
const crypto = require('crypto');
const express = require('express');
const cors = require('cors');
const bcrypt = require('bcryptjs');
const { WebSocketServer } = require('ws');

require('dotenv').config();

const pool = require('./db');
const { signToken, authMiddleware } = require('./auth');

const {
  generateCommentary,
  moderateChat,
  askMatch
} = require('./llm');

const app = express();

app.use(cors());
app.use(express.json());

const server = http.createServer(app);

const wss = new WebSocketServer({
  server,
  path: '/ws/match/demo'
});

// ---------------- HEALTH CHECK ----------------

app.get('/api/health', async (_req, res) => {
  try {
    await pool.query('SELECT 1');

    res.json({
      ok: true,
      service: 'krikbuzz-backend',
      database: 'PostgreSQL'
    });

  } catch (error) {
    console.error('Database health error:', error.message);

    res.status(503).json({
      ok: false,
      error: 'Database unavailable'
    });
  }
});

// ---------------- WEBSOCKET ----------------

function broadcast(payload) {
  const msg = JSON.stringify(payload);

  wss.clients.forEach(client => {
    if (client.readyState === 1) {
      try {
        client.send(msg);
      } catch (error) {
        console.error('WebSocket send error:', error.message);
      }
    }
  });
}

// ---------------- AUTH ----------------

// REGISTER

app.post('/api/auth/register', async (req, res) => {
  try {
    const { username, email, password } = req.body || {};

    if (!username || !email || !password) {
      return res.status(400).json({
        error: 'username, email, password required'
      });
    }

    if (
      typeof username !== 'string' ||
      typeof email !== 'string' ||
      typeof password !== 'string'
    ) {
      return res.status(400).json({
        error: 'Invalid input'
      });
    }

    if (password.length < 6) {
      return res.status(400).json({
        error: 'Password must contain at least 6 characters'
      });
    }

    const cleanUsername = username.trim();
    const cleanEmail = email.trim().toLowerCase();

    if (!cleanUsername || !cleanEmail) {
      return res.status(400).json({
        error: 'Username and email cannot be empty'
      });
    }

    const id = crypto.randomUUID();

    const hash = await bcrypt.hash(password, 10);

    await pool.query(
      `INSERT INTO users
       (id, username, email, password_hash)
       VALUES ($1, $2, $3, $4)`,
      [id, cleanUsername, cleanEmail, hash]
    );

    const token = signToken({
      id,
      username: cleanUsername
    });

    res.status(201).json({
      token,
      user: {
        id,
        username: cleanUsername,
        total_points: 0
      }
    });

  } catch (error) {
    console.error('Register error:', error);

    if (error.code === '23505') {
      return res.status(409).json({
        error: 'Username or email already exists'
      });
    }

    res.status(500).json({
      error: 'Registration failed'
    });
  }
});

// LOGIN

app.post('/api/auth/login', async (req, res) => {
  try {
    const { email, password } = req.body || {};

    if (!email || !password) {
      return res.status(400).json({
        error: 'Email and password required'
      });
    }

    const cleanEmail = String(email).trim().toLowerCase();

    const result = await pool.query(
      'SELECT * FROM users WHERE email = $1',
      [cleanEmail]
    );

    const user = result.rows[0];

    if (
      !user ||
      !(await bcrypt.compare(password, user.password_hash))
    ) {
      return res.status(401).json({
        error: 'Invalid credentials'
      });
    }

    const token = signToken(user);

    res.json({
      token,
      user: {
        id: user.id,
        username: user.username,
        total_points: user.total_points
      }
    });

  } catch (error) {
    console.error('Login error:', error);

    res.status(500).json({
      error: 'Login failed'
    });
  }
});

// ---------------- MATCH ----------------

// GET MATCH

app.get('/api/matches/demo', async (_req, res) => {
  try {
    const mResult = await pool.query(
      "SELECT * FROM matches WHERE id = 'demo'"
    );

    if (mResult.rows.length === 0) {
      return res.status(404).json({
        error: 'Demo match not found'
      });
    }

    const bResult = await pool.query(
      `SELECT * FROM balls
       WHERE match_id = 'demo'
       ORDER BY seq_no DESC
       LIMIT 15`
    );

    res.json({
      match: mResult.rows[0],
      balls: bResult.rows
    });

  } catch (error) {
    console.error('Match error:', error);

    res.status(500).json({
      error: 'Could not fetch match'
    });
  }
});

// ---------------- CATCH-UP BALLS ----------------

app.get('/api/matches/demo/balls', async (req, res) => {
  try {
    const sinceSeq = Number(req.query.sinceSeq || 0);

    if (!Number.isInteger(sinceSeq) || sinceSeq < 0) {
      return res.status(400).json({
        error: 'Invalid sinceSeq'
      });
    }

    const result = await pool.query(
      `SELECT * FROM balls
       WHERE match_id = 'demo'
       AND seq_no > $1
       ORDER BY seq_no ASC`,
      [sinceSeq]
    );

    res.json({
      balls: result.rows
    });

  } catch (error) {
    console.error('Balls error:', error);

    res.status(500).json({
      error: 'Could not fetch balls'
    });
  }
});

// ---------------- PREDICTIONS ----------------

app.post(
  '/api/matches/demo/predictions',
  authMiddleware,
  async (req, res) => {
    try {
      const { predictedOutcome } = req.body || {};

      const valid = ['0', '1', '2', '4', '6', 'WICKET'];

      if (!valid.includes(String(predictedOutcome))) {
        return res.status(400).json({
          error: 'Invalid outcome'
        });
      }

      const userId = req.user?.userId || req.user?.id;

      if (!userId) {
        return res.status(401).json({
          error: 'User not authenticated'
        });
      }

      const mResult = await pool.query(
        "SELECT current_seq FROM matches WHERE id = 'demo'"
      );

      if (!mResult.rows.length) {
        return res.status(404).json({
          error: 'Match not found'
        });
      }

      const targetSeq =
        Number(mResult.rows[0].current_seq || 0) + 1;

      await pool.query(
        `INSERT INTO predictions
         (user_id, match_id, target_seq, predicted_outcome)
         VALUES ($1, $2, $3, $4)`,
        [
          userId,
          'demo',
          targetSeq,
          String(predictedOutcome)
        ]
      );

      res.status(201).json({
        targetSeq,
        predictedOutcome
      });

    } catch (error) {
      console.error('Prediction error:', error);

      res.status(500).json({
        error: 'Prediction failed'
      });
    }
  }
);

// ---------------- LEADERBOARD ----------------

app.get('/api/leaderboard', async (_req, res) => {
  try {
    const result = await pool.query(
      `SELECT id, username, total_points
       FROM users
       ORDER BY total_points DESC
       LIMIT 20`
    );

    res.json({
      leaderboard: result.rows
    });

  } catch (error) {
    console.error('Leaderboard error:', error);

    res.status(500).json({
      error: 'Could not fetch leaderboard'
    });
  }
});

// ---------------- CHAT ----------------

// GET CHAT

app.get('/api/matches/demo/chat', async (_req, res) => {
  try {
    const result = await pool.query(
      `SELECT id, username, message, created_at
       FROM chat_messages
       WHERE match_id = 'demo'
       AND is_flagged = FALSE
       ORDER BY id DESC
       LIMIT 50`
    );

    res.json({
      messages: result.rows.reverse()
    });

  } catch (error) {
    console.error('Chat fetch error:', error);

    res.status(500).json({
      error: 'Could not fetch messages'
    });
  }
});

// SEND CHAT

app.post(
  '/api/matches/demo/chat',
  authMiddleware,
  async (req, res) => {
    try {
      const { message } = req.body || {};

      if (
        typeof message !== 'string' ||
        !message.trim()
      ) {
        return res.status(400).json({
          error: 'Empty message'
        });
      }

      const userId = req.user?.userId || req.user?.id;

      if (!userId) {
        return res.status(401).json({
          error: 'User not authenticated'
        });
      }

      const cleanMessage = message.trim();

      const flagged = await moderateChat(cleanMessage);

      const result = await pool.query(
        `INSERT INTO chat_messages
         (match_id, user_id, username, message, is_flagged)
         VALUES ($1, $2, $3, $4, $5)
         RETURNING id`,
        [
          'demo',
          userId,
          req.user.username,
          cleanMessage,
          flagged
        ]
      );

      if (flagged) {
        return res.status(202).json({
          flagged: true,
          message: 'Message held by AI moderation'
        });
      }

      const payload = {
        type: 'CHAT_MESSAGE',
        id: result.rows[0].id,
        username: req.user.username,
        message: cleanMessage
      };

      broadcast(payload);

      res.status(201).json(payload);

    } catch (error) {
      console.error('Chat error:', error);

      res.status(500).json({
        error: 'Could not send message'
      });
    }
  }
);

// ---------------- ASK THE MATCH ----------------

app.post('/api/matches/demo/ask', async (req, res) => {
  try {
    const { question } = req.body || {};

    if (
      typeof question !== 'string' ||
      !question.trim()
    ) {
      return res.status(400).json({
        error: 'question required'
      });
    }

    const mResult = await pool.query(
      "SELECT * FROM matches WHERE id = 'demo'"
    );

    if (!mResult.rows.length) {
      return res.status(404).json({
        error: 'Match not found'
      });
    }

    const bResult = await pool.query(
      `SELECT * FROM balls
       WHERE match_id = 'demo'
       ORDER BY seq_no DESC
       LIMIT 10`
    );

    const answer = await askMatch({
      question: question.trim(),
      match: mResult.rows[0],
      recentBalls: bResult.rows
    });

    res.json({ answer });

  } catch (error) {
    console.error('Ask match error:', error);

    res.status(500).json({
      error: 'Could not answer question'
    });
  }
});

// ---------------- BALL SIMULATOR ----------------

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

  let client = null;
  let transactionStarted = false;
  let ballPayload = null;

  try {
    client = await pool.connect();

    await client.query('BEGIN');
    transactionStarted = true;

    // Lock match row.
    // This prevents multiple simulator processes
    // from reading the same sequence number.

    const mResult = await client.query(
      `SELECT *
       FROM matches
       WHERE id = $1
       FOR UPDATE`,
      ['demo']
    );

    let match = mResult.rows[0];

    if (!match) {
      throw new Error('Demo match not found in database');
    }

    // Find the actual latest sequence in balls table.
    // This also repairs a stale current_seq value.

    const seqResult = await client.query(
      `SELECT COALESCE(MAX(seq_no), 0) AS max_seq
       FROM balls
       WHERE match_id = $1`,
      ['demo']
    );

    const databaseMaxSeq = Number(
      seqResult.rows[0].max_seq || 0
    );

    const currentSeq = Math.max(
      Number(match.current_seq || 0),
      databaseMaxSeq
    );

    // Reset innings when 10 wickets or 120 balls reached.

    const newInnings =
      Number(match.wickets) >= 10 ||
      (
        currentSeq > 0 &&
        currentSeq % 120 === 0
      );

    let currentRuns = Number(match.runs || 0);
    let currentWickets = Number(match.wickets || 0);

    if (newInnings) {
      currentRuns = 0;
      currentWickets = 0;
    }

    // Generate next unique sequence number.

    const seqNo = currentSeq + 1;

    const inningsSeq = ((seqNo - 1) % 120) + 1;

    const overLabel =
      `${Math.floor((inningsSeq - 1) / 6)}.${((inningsSeq - 1) % 6) + 1}`;

    // Select random outcome.

    const pick =
      outcomes[Math.floor(Math.random() * outcomes.length)];

    const totalRuns =
      currentRuns + (pick.wicket ? 0 : pick.runs);

    const totalWickets =
      currentWickets + (pick.wicket ? 1 : 0);

    // Generate commentary.

    const commentary = await generateCommentary({
      overLabel,
      runsScored: pick.runs,
      isWicket: pick.wicket,
      totalRuns,
      totalWickets
    });

    // Insert ball.

    await client.query(
      `INSERT INTO balls
       (match_id, seq_no, over_label, runs_scored, is_wicket, commentary)
       VALUES ($1, $2, $3, $4, $5, $6)`,
      [
        'demo',
        seqNo,
        overLabel,
        pick.runs,
        pick.wicket,
        commentary
      ]
    );

    // Update match score.

    await client.query(
      `UPDATE matches
       SET runs = $1,
           wickets = $2,
           current_seq = $3,
           updated_at = CURRENT_TIMESTAMP
       WHERE id = $4`,
      [
        totalRuns,
        totalWickets,
        seqNo,
        'demo'
      ]
    );

    // Resolve predictions in the same transaction.

    const actual = pick.wicket
      ? 'WICKET'
      : String(pick.runs);

    const pResult = await client.query(
      `SELECT id, user_id, predicted_outcome
       FROM predictions
       WHERE match_id = $1
       AND target_seq = $2
       AND is_resolved = FALSE`,
      ['demo', seqNo]
    );

    for (const p of pResult.rows) {
      const pts =
        p.predicted_outcome === actual
          ? (pick.wicket ? 25 : 10)
          : 0;

      await client.query(
        `UPDATE predictions
         SET is_resolved = TRUE,
             points_awarded = $1
         WHERE id = $2`,
        [pts, p.id]
      );

      if (pts > 0) {
        await client.query(
          `UPDATE users
           SET total_points = total_points + $1
           WHERE id = $2`,
          [pts, p.user_id]
        );
      }
    }

    // Commit all database changes.

    await client.query('COMMIT');
    transactionStarted = false;

    // Prepare WebSocket event after successful commit.

    ballPayload = {
      type: 'BALL_UPDATE',
      matchId: 'demo',
      seqNo,
      overLabel,
      runsScored: pick.runs,
      isWicket: pick.wicket,
      totalRuns,
      totalWickets,
      commentary
    };

    console.log(
      `Simulator: Ball ${seqNo} added successfully`
    );

  } catch (error) {
    if (client && transactionStarted) {
      try {
        await client.query('ROLLBACK');
      } catch (rollbackError) {
        console.error('Rollback error:', rollbackError.message);
      }
    }

    console.error('\n========== SIMULATOR ERROR ==========');
    console.error('Message:', error?.message || error);
    console.error('Error Code:', error?.code || 'N/A');
    console.error('Error Detail:', error?.detail || 'N/A');
    console.error('======================================\n');

  } finally {
    if (client) {
      client.release();
    }

    simLock = false;
  }

  // Broadcast only after successful database commit.

  if (ballPayload) {
    broadcast(ballPayload);
  }
}

// Start simulator immediately and then every 3 seconds.

simulateBall();

setInterval(simulateBall, 3000);

// ---------------- SERVER ----------------

const PORT = Number(process.env.PORT || 8080);

server.listen(PORT, () => {
  console.log(`Krikbuzz backend running on :${PORT}`);
});
