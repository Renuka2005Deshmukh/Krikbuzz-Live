
const GEMINI_API_KEY = process.env.GEMINI_API_KEY;
const GEMINI_MODEL = process.env.GEMINI_MODEL || 'gemini-2.5-flash-lite';

const GREETING_RE = /^(hi|hello|hey|yo|namaste|sup|hola)[!.?\s]*$/i;

function getInningBalls(currentSeq = 0) {
  const seq = Number(currentSeq) || 0;
  if (seq <= 0) return 0;
  return seq % 120 || 120;
}

function formatOvers(balls) {
  return `${Math.floor(balls / 6)}.${balls % 6}`;
}

// Gemini AI API
async function callGemini(prompt) {
  if (!GEMINI_API_KEY) {
    console.error('Gemini API Key missing!');
    return null;
  }

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 15000);

  try {
    const res = await fetch(
      `https://generativelanguage.googleapis.com/v1beta/models/${GEMINI_MODEL}:generateContent?key=${GEMINI_API_KEY}`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          contents: [{ parts: [{ text: prompt }] }],
          generationConfig: {
            temperature: 0.8,
            maxOutputTokens: 200
          }
        }),
        signal: controller.signal
      }
    );

    const data = await res.json();

    if (!res.ok) {
      console.error('Gemini API Error:', res.status, data);
      return null;
    }

    const answer = data?.candidates?.[0]?.content?.parts
      ?.map(p => p.text || '')
      .join('')
      .trim();

    if (!answer) {
      console.error('Gemini empty response:', data);
      return null;
    }

    console.log('Gemini AI Response:', answer);
    return answer;

  } catch (error) {
    console.error('Gemini Connection Error:', error.message);
    return null;
  } finally {
    clearTimeout(timeout);
  }
}

// Ball Commentary
async function generateCommentary({
  overLabel,
  runsScored,
  isWicket,
  totalRuns,
  totalWickets
}) {
  const outcome = isWicket ? 'WICKET' : `${runsScored} runs`;

  const ai = await callGemini(
    `You are a professional cricket commentator.
     Write one exciting commentary line, maximum 14 words.
     Over: ${overLabel}.
     Outcome: ${outcome}.
     Score: ${totalRuns}/${totalWickets}.`
  );

  if (ai) return ai;

  if (isWicket) return `${overLabel} - OUT! Big breakthrough!`;
  if (runsScored === 6) return `${overLabel} - SIX! Massive hit!`;
  if (runsScored === 4) return `${overLabel} - FOUR! Cleanly struck!`;

  return `${overLabel} - ${runsScored} run(s).`;
}

// Chat Moderation
async function moderateChat(message) {
  const lower = String(message || '').toLowerCase();

  const badWords = ['spam', 'scam', 'idiot', 'hate'];
  const ruleFlag = badWords.some(w => lower.includes(w));

  const ai = await callGemini(
    `Reply ONLY YES or NO.
     Is this fan chat toxic or spam?
     Message: "${message}"`
  );

  if (ai) {
    return ai.toUpperCase().startsWith('YES');
  }

  return ruleFlag;
}

// AI Match Assistant
async function askMatch({
  question,
  match,
  recentBalls = []
}) {
  const cleanQ = String(question || '').trim();

  const inningBalls = getInningBalls(match?.current_seq);
  const overs = formatOvers(inningBalls);

  const runRate = inningBalls > 0
    ? ((Number(match?.runs) || 0) / (inningBalls / 6)).toFixed(2)
    : '0.00';

  if (GREETING_RE.test(cleanQ)) {
    return `Hi! ${match.team_a} vs ${match.team_b} is live at ${match.runs}/${match.wickets} (${overs} ov, RR ${runRate}). Ask about score, momentum, or recent balls.`;
  }

  const summary = recentBalls
    .slice(0, 10)
    .map(b =>
      `${b.over_label}: ${b.is_wicket ? 'WICKET' : b.runs_scored} (${b.commentary})`
    )
    .join(' | ');

  const ai = await callGemini(
    `You are an expert cricket analyst.

    Match: ${match.team_a} vs ${match.team_b}
    Current Score: ${match.runs}/${match.wickets}
    Overs: ${overs}
    Run Rate: ${runRate}
    Recent Balls: ${summary || 'No recent balls available'}

    Answer the user's cricket question accurately and concisely.
    Use the match information provided.
    If information is unavailable, say so honestly.

    User Question: ${cleanQ}`
  );

  if (ai) return ai;

  return `${match.team_a} vs ${match.team_b}: ${match.runs}/${match.wickets} in ${overs} overs (RR ${runRate}). Gemini AI is currently unavailable.`;
}

module.exports = {
  generateCommentary,
  moderateChat,
  askMatch
};
