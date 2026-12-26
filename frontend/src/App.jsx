import React, { useEffect, useRef, useState } from 'react';
import './App.css';

const API = import.meta.env.VITE_API_URL || 'http://localhost:8080';
const WS_URL = import.meta.env.VITE_WS_URL || 'ws://localhost:8080/ws/match/demo';

function maskHandle(name = '') {
  if (!name) return 'Fan';
  if (name.includes('@')) return name.split('@')[0];
  return name;
}

function mergeBalls(prev, incoming) {
  const map = new Map(prev.map(b => [b.seq_no, b]));
  for (const b of incoming) {
    if (b?.seq_no != null) map.set(b.seq_no, b);
  }
  return Array.from(map.values())
    .sort((a, b) => b.seq_no - a.seq_no)
    .slice(0, 15);
}

export default function App() {
  const [match, setMatch] = useState({
    team_a: 'INDIA',
    team_b: 'AUSTRALIA',
    runs: 0,
    wickets: 0,
    current_seq: 0
  });

  const [balls, setBalls] = useState([]);
  const [leaderboard, setLeaderboard] = useState([]);
  const [chat, setChat] = useState([]);
  const [chatInput, setChatInput] = useState('');
  const [question, setQuestion] = useState('');
  const [answer, setAnswer] = useState('');
  const [notice, setNotice] = useState('');
  const [loadingAI, setLoadingAI] = useState(false);
  const [token, setToken] = useState(() => localStorage.getItem('kb_token') || '');
  const [authForm, setAuthForm] = useState({ username: '', email: '', password: '' });

  const lastSeqRef = useRef(Number(localStorage.getItem('kb_last_seq') || 0));
  const lbTimerRef = useRef(null);

  const scheduleLeaderboardRefresh = () => {
    if (lbTimerRef.current) return;
    lbTimerRef.current = setTimeout(() => {
      lbTimerRef.current = null;
      fetch(`${API}/api/leaderboard`)
        .then(r => (r.ok ? r.json() : null))
        .then(data => {
          if (data?.leaderboard) setLeaderboard(data.leaderboard);
        })
        .catch(() => {});
    }, 1500);
  };

  async function catchUpBalls() {
    try {
      const res = await fetch(
        `${API}/api/matches/demo/balls?sinceSeq=${lastSeqRef.current}`
      );
      if (!res.ok) return;
      const data = await res.json();

      if (data.balls?.length) {
        setBalls(prev => mergeBalls(prev, data.balls));
        const maxSeq = Math.max(...data.balls.map(b => b.seq_no));
        lastSeqRef.current = Math.max(lastSeqRef.current, maxSeq);
        localStorage.setItem('kb_last_seq', String(lastSeqRef.current));
        setMatch(m => ({ ...m, current_seq: Math.max(m.current_seq, maxSeq) }));
      }
    } catch (err) {
      console.error('Catch-up error:', err);
    }
  }

  async function syncState() {
    try {
      const [matchRes, lbRes, chatRes] = await Promise.all([
        fetch(`${API}/api/matches/demo`),
        fetch(`${API}/api/leaderboard`),
        fetch(`${API}/api/matches/demo/chat`)
      ]);

      if (!matchRes.ok) throw new Error('Match fetch failed');
      const data = await matchRes.json();

      if (data.match) {
        setMatch(data.match);
        const seq = Math.max(lastSeqRef.current, data.match.current_seq || 0);
        lastSeqRef.current = seq;
        localStorage.setItem('kb_last_seq', String(seq));
      }
      if (data.balls) setBalls(mergeBalls([], data.balls));

      if (lbRes.ok) {
        const lb = await lbRes.json();
        setLeaderboard(lb.leaderboard || []);
      }
      if (chatRes.ok) {
        const ch = await chatRes.json();
        setChat(ch.messages || []);
      }
    } catch {
      setNotice('Unable to connect to server. Check backend.');
    }
  }

  useEffect(() => {
    syncState();

    let ws;
    let reconnectTimer;
    let retryDelay = 1000;
    let active = true;

    const connect = () => {
      if (!active) return;
      ws = new WebSocket(WS_URL);

      ws.onopen = () => {
        retryDelay = 1000;
        setNotice('');
        catchUpBalls();
      };

      ws.onmessage = e => {
        let evt;
        try {
          evt = JSON.parse(e.data);
        } catch {
          return;
        }

        if (evt.type === 'BALL_UPDATE') {
          const seq = Number(evt.seqNo);
          if (seq <= lastSeqRef.current) return;

          lastSeqRef.current = seq;
          localStorage.setItem('kb_last_seq', String(seq));

          setMatch(m => ({
            ...m,
            runs: evt.totalRuns,
            wickets: evt.totalWickets,
            current_seq: seq
          }));

          setBalls(prev =>
            mergeBalls(prev, [
              {
                seq_no: seq,
                over_label: evt.overLabel,
                runs_scored: evt.runsScored,
                is_wicket: evt.isWicket,
                commentary: evt.commentary
              }
            ])
          );

          scheduleLeaderboardRefresh();
        }

        if (evt.type === 'CHAT_MESSAGE') {
          const msgId = evt.id || `${evt.created_at || ''}-${evt.username}-${evt.message}`;
          setChat(prev => {
            if (prev.some(item => (item.id || `${item.created_at || ''}-${item.username}-${item.message}`) === msgId)) {
              return prev;
            }
            return [...prev.slice(-49), evt];
          });
        }
      };

      ws.onclose = () => {
        if (!active) return;
        reconnectTimer = setTimeout(connect, retryDelay);
        retryDelay = Math.min(retryDelay * 1.5, 10000);
      };

      ws.onerror = () => ws.close();
    };

    connect();

    return () => {
      active = false;
      clearTimeout(reconnectTimer);
      clearTimeout(lbTimerRef.current);
      ws?.close();
    };
  }, []);

  async function handleAuth(mode) {
    try {
      const payload =
        mode === 'login'
          ? { email: authForm.email, password: authForm.password }
          : authForm;

      const res = await fetch(`${API}/api/auth/${mode}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload)
      });

      const data = await res.json();
      if (!res.ok) {
        setNotice(data.error || 'Authentication failed');
        return;
      }

      if (data.token) {
        setToken(data.token);
        localStorage.setItem('kb_token', data.token);
        setAuthForm({ username: '', email: '', password: '' });
        setNotice(`Welcome ${maskHandle(data.user?.username)}`);
      }
    } catch {
      setNotice('Server connection failed');
    }
  }

  function logout() {
    setToken('');
    localStorage.removeItem('kb_token');
    setNotice('Logged out successfully');
  }

  async function predict(predictedOutcome) {
    if (!token) return setNotice('Please login before predicting');
    try {
      const res = await fetch(`${API}/api/matches/demo/predictions`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`
        },
        body: JSON.stringify({ predictedOutcome })
      });
      const data = await res.json();
      setNotice(
        res.ok
          ? `Prediction saved for ball #${data.targetSeq}`
          : data.error || 'Prediction failed'
      );
    } catch {
      setNotice('Prediction server error');
    }
  }

  async function sendChat(e) {
    e.preventDefault();
    if (!token) return setNotice('Login first to join the fan chat');
    if (!chatInput.trim()) return;

    try {
      const res = await fetch(`${API}/api/matches/demo/chat`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`
        },
        body: JSON.stringify({ message: chatInput.trim() })
      });
      if (!res.ok) {
        const data = await res.json();
        setNotice(data.error || 'Message failed');
        return;
      }
      setChatInput('');
    } catch {
      setNotice('Chat server error');
    }
  }

  async function askAI(e) {
    e.preventDefault();
    if (!question.trim()) return;

    setLoadingAI(true);
    setAnswer('');
    try {
      const res = await fetch(`${API}/api/matches/demo/ask`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ question: question.trim() })
      });
      const data = await res.json();
      setAnswer(data.answer || data.error || 'No answer received');
    } catch {
      setAnswer('Unable to connect to AI service.');
    } finally {
      setLoadingAI(false);
    }
  }

  const inningBalls = match.current_seq % 120 || (match.current_seq ? 120 : 0);
  const overs = `${Math.floor(inningBalls / 6)}.${inningBalls % 6}`;
  const runRate = inningBalls > 0 ? (match.runs / (inningBalls / 6)).toFixed(2) : '0.00';

  return (
    <div className="app">
      <nav className="navbar">
        <div className="brand">
          <div className="brand-icon">🏏</div>
          <div>
            <h1>KRIK<span>BUZZ</span></h1>
            <small>LIVE CRICKET CENTRE</small>
          </div>
        </div>
        <div className="nav-right">
          <span className="nav-live"><span className="live-dot"></span> LIVE MATCH</span>
          {token ? (
            <button className="logout-btn" onClick={logout}>Logout ↗</button>
          ) : (
            <a href="#login" className="nav-login">Login</a>
          )}
        </div>
      </nav>

      {notice && (
        <div className="notice">
          <span>{notice}</span>
          <button onClick={() => setNotice('')}>×</button>
        </div>
      )}

      <section className="hero">
        <div className="hero-top">
          <div>
            <span className="match-label">INTERNATIONAL • DEMO MATCH</span>
            <h2>Match Centre</h2>
          </div>
          <span className="live-pill"><span className="live-dot"></span> LIVE</span>
        </div>

        <div className="scoreboard">
          <div className="team">
            <div className="team-flag">🇮🇳</div>
            <h3>{match.team_a}</h3>
            <small>HOME TEAM</small>
          </div>

          <div className="score-main">
            <div className="main-score">{match.runs}<span>/{match.wickets}</span></div>
            <div className="overs">OVERS {overs}</div>
            <div className="vs">VS</div>
          </div>

          <div className="team">
            <div className="team-flag">🇦🇺</div>
            <h3>{match.team_b}</h3>
            <small>AWAY TEAM</small>
          </div>
        </div>

        <div className="match-stats">
          <div><small>RUN RATE</small><strong>{runRate}</strong></div>
          <div><small>WICKETS</small><strong>{match.wickets}/10</strong></div>
          <div><small>BALLS</small><strong>{inningBalls}</strong></div>
          <div><small>STATUS</small><strong className="status-live">● LIVE</strong></div>
        </div>
      </section>

      <main className="dashboard">
        <div className="main-column">
          <section className="panel">
            <div className="panel-heading">
              <div>
                <span className="eyebrow">MATCH UPDATES</span>
                <h2>Ball-by-Ball Commentary</h2>
              </div>
              <span className="count-tag">{balls.length} BALLS</span>
            </div>

            <div className="ball-feed">
              {balls.length === 0 && <p className="empty-state">Waiting for match updates...</p>}
              {balls.map(b => (
                <div className="ball-item" key={b.seq_no}>
                  <div className={`ball-number ${b.is_wicket ? 'wicket' : ''}`}>
                    {b.over_label || b.seq_no}
                  </div>
                  <div className="ball-details">
                    <strong>{b.commentary || 'Ball update'}</strong>
                    <small>Ball #{b.seq_no}</small>
                  </div>
                  <span className={`ball-result ${b.is_wicket ? 'wicket' : ''}`}>
                    {b.is_wicket ? 'W' : `+${b.runs_scored ?? 0}`}
                  </span>
                </div>
              ))}
            </div>
          </section>

          <section className="panel">
            <div className="panel-heading">
              <div>
                <span className="eyebrow">MAKE YOUR CALL</span>
                <h2>Predict the Next Ball</h2>
              </div>
              <span className="prediction-icon">🎯</span>
            </div>
            <p className="muted">What will happen on the next delivery?</p>
            <div className="prediction-grid">
              {['0', '1', '2', '4', '6', 'WICKET'].map(o => (
                <button
                  className={o === 'WICKET' ? 'prediction-wicket' : 'prediction-btn'}
                  key={o}
                  onClick={() => predict(o)}
                >
                  {o}
                </button>
              ))}
            </div>
            {!token && <p className="login-hint">Login to save your prediction.</p>}
          </section>

          <section className="panel ai-panel">
            <div className="panel-heading">
              <div>
                <span className="eyebrow">POWERED BY AI</span>
                <h2>Ask the Match</h2>
              </div>
              <div className="ai-icon">✦ AI</div>
            </div>
            <p className="muted">Ask anything about the ongoing match.</p>
            <form className="ask-form" onSubmit={askAI}>
              <input
                value={question}
                onChange={e => setQuestion(e.target.value)}
                placeholder="e.g. Who is on top?"
              />
              <button type="submit" disabled={loadingAI}>
                {loadingAI ? 'Thinking...' : 'Ask AI ↗'}
              </button>
            </form>
            {answer && (
              <div className="ai-answer">
                <span>✦ AI RESPONSE</span>
                <p>{answer}</p>
              </div>
            )}
          </section>
        </div>

        <aside className="side-column">
          {!token ? (
            <section className="panel auth-panel" id="login">
              <div className="panel-heading">
                <div>
                  <span className="eyebrow">FAN ACCOUNT</span>
                  <h2>Join Krikbuzz</h2>
                </div>
                <span>👤</span>
              </div>
              <input
                placeholder="Username (for register)"
                value={authForm.username}
                onChange={e => setAuthForm({ ...authForm, username: e.target.value })}
              />
              <input
                placeholder="Email address"
                autoComplete="off"
                value={authForm.email}
                onChange={e => setAuthForm({ ...authForm, email: e.target.value })}
              />
              <input
                type="password"
                placeholder="Password"
                value={authForm.password}
                onChange={e => setAuthForm({ ...authForm, password: e.target.value })}
              />
              <div className="auth-buttons">
                <button onClick={() => handleAuth('login')}>Login</button>
                <button onClick={() => handleAuth('register')}>Register</button>
              </div>
            </section>
          ) : (
            <section className="panel logged-panel">
              <span>✓ ACCOUNT CONNECTED</span>
              <strong>Welcome, Fan!</strong>
              <small>Your predictions and chat are enabled.</small>
            </section>
          )}

          <section className="panel">
            <div className="panel-heading">
              <div>
                <span className="eyebrow">FAN COMMUNITY</span>
                <h2>Live Fan Chat</h2>
              </div>
              <span>💬</span>
            </div>
            <div className="chat-box">
              {chat.length === 0 && <p className="empty-state">No messages yet. Say hello!</p>}
              {chat.map((c, i) => {
                const label = maskHandle(c.username);
                return (
                  <div className="chat-message" key={c.id || `${label}-${i}`}>
                    <div className="chat-avatar">{label.charAt(0).toUpperCase()}</div>
                    <div>
                      <strong>{label}</strong>
                      <p>{c.message}</p>
                    </div>
                  </div>
                );
              })}
            </div>
            <form className="chat-form" onSubmit={sendChat}>
              <input
                value={chatInput}
                onChange={e => setChatInput(e.target.value)}
                placeholder="Share your thoughts..."
              />
              <button type="submit">➤</button>
            </form>
          </section>

          <section className="panel">
            <div className="panel-heading">
              <div>
                <span className="eyebrow">TOP FANS</span>
                <h2>Leaderboard</h2>
              </div>
              <span>🏆</span>
            </div>
            <div className="leaderboard">
              {leaderboard.length === 0 && <p className="empty-state">No rankings yet.</p>}
              {leaderboard.map((u, idx) => (
                <div className="leader-row" key={u.id}>
                  <div className={`rank rank-${idx + 1}`}>{idx + 1}</div>
                  <div className="leader-user">
                    <strong>{maskHandle(u.username)}</strong>
                    <small>Cricket Fan</small>
                  </div>
                  <strong className="points">{u.total_points} pts</strong>
                </div>
              ))}
            </div>
          </section>
        </aside>
      </main>

      <footer className="footer">
        <div className="brand footer-brand">🏏 KRIK<span>BUZZ</span></div>
        <p>Built for cricket fans. Powered by technology.</p>
        <small>© 2026 Krikbuzz Live • Demo Match Centre</small>
      </footer>
    </div>
  );
}