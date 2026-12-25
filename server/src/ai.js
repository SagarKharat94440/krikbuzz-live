const abusePatterns = [
  /\b(kill yourself|go die|rape|cunt|fuck you|motherfucker)\b/i,
  /\b(n[i1]gg(?:er|a)?|f[a4]gg?ot|wh[o0]re)\b/i
];
let groqUnavailable = false;

function getGroqKey() {
  return process.env.GROQ_API_KEY;
}

async function askGroq(system, prompt, temperature = 0.2) {
  if (groqUnavailable) return null;
  const apiKey = getGroqKey();
  if (!apiKey) return null;
  const model = process.env.GROQ_MODEL || 'openai/gpt-oss-120b';
  const usesGptOss = model.startsWith('openai/gpt-oss-');
  const response = await fetch('https://api.groq.com/openai/v1/chat/completions', {
    method: 'POST',
    headers: { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json' },
    signal: AbortSignal.timeout(7000),
    body: JSON.stringify({
      model,
      temperature: usesGptOss ? 1 : temperature,
      max_completion_tokens: 256,
      ...(usesGptOss ? { reasoning_effort: 'low' } : {}),
      messages: [{ role: 'system', content: system }, { role: 'user', content: prompt }]
    })
  });
  if (!response.ok) {
    const body = await response.text();
    let detail = body;
    try {
      const parsed = JSON.parse(body);
      detail = parsed.error?.message || parsed.error?.code || body;
    } catch {
      detail = body;
    }
    if (response.status === 404) groqUnavailable = true;
    throw new Error(`Groq request failed (${response.status}): ${String(detail).slice(0, 240)}`);
  }
  const result = await response.json();
  return result.choices?.[0]?.message?.content?.trim() || null;
}

export function fallbackCommentary(ball) {
  if (ball.wicket) {
    const dismissal = ball.wicketType ? ball.wicketType.replaceAll('_', ' ') : 'out';
    return `${ball.dismissedBatter || ball.batter || 'The batter'} is ${dismissal}.`;
  }
  if (ball.extraType === 'wide') return `Wide ball. ${ball.extras} extra${ball.extras === 1 ? '' : 's'} added.`;
  if (ball.extraType === 'no_ball') return `No-ball. ${ball.runs + ball.extras} run${ball.runs + ball.extras === 1 ? '' : 's'} added; free hit next.`;
  if (ball.extraType === 'bye' || ball.extraType === 'leg_bye') return `${ball.extras} ${ball.extraType.replace('_', ' ')}${ball.extras === 1 ? '' : 's'} taken.`;
  if (ball.runs === 6) return `SIX! ${ball.batter || 'The batter'} sends it over the rope.`;
  if (ball.runs === 4) return `FOUR! ${ball.batter || 'The batter'} finds the boundary.`;
  if (ball.runs === 0) return `Dot ball. The bowler wins that exchange.`;
  return `${ball.runs} run${ball.runs === 1 ? '' : 's'} taken by ${ball.batter || 'the batting side'}.`;
}

export async function generateCommentary(ball) {
  try {
    const text = await askGroq(
      'Write one lively, concise cricket commentary line using only the supplied delivery facts. Do not infer the match situation or add facts.',
      JSON.stringify({
        batter: ball.batter,
        runs: ball.runs,
        extras: ball.extras,
        wicket: ball.wicket,
        over: ball.over,
        ball: ball.ball
      }),
      0.65
    );
    return text?.slice(0, 180) || null;
  } catch (error) {
    console.error('Commentary generation failed:', error.message);
    return null;
  }
}

export async function moderateMessage(text) {
  if (abusePatterns.some(pattern => pattern.test(text))) return false;
  try {
    const result = await askGroq(
      'You moderate short public cricket fan chat. Reply only ALLOW or BLOCK. Block hate, threats, harassment, sexual abuse, and targeted slurs. Allow ordinary sports banter.',
      text,
      0
    );
    if (result) return !/^BLOCK\b/i.test(result);
  } catch (error) {
    console.error('AI moderation failed; applying local abuse rules:', error.message);
  }
  return true;
}

export async function classifyMatchQuestion(question) {
  try {
    const result = await askGroq(
      'Classify the cricket question into exactly one label: score, wickets, overs, run_rate, top_scorer, unsupported. Return only the label. Classify requests for predictions or future outcomes as unsupported.',
      question,
      0
    );
    const label = result?.toLowerCase().replace(/[^a-z_]/g, '');
    return ['score', 'wickets', 'overs', 'run_rate', 'top_scorer', 'unsupported'].includes(label) ? label : null;
  } catch (error) {
    console.error('Question classification failed; using local intent matching:', error.message);
    return null;
  }
}

export async function selectInningsHighlights(candidates) {
  const ids = candidates.map(candidate => candidate.id);
  try {
    const result = await askGroq(
      'Select exactly three IDs from the supplied factual innings highlights. Return only a comma-separated list of IDs. Do not write any new text or facts.',
      JSON.stringify(candidates.map(({ id, text }) => ({ id, fact: text }))),
      0
    );
    const selectedIds = [...new Set((result?.match(/[a-z0-9_-]+/gi) || []).filter(id => ids.includes(id)))].slice(0, 3);
    if (selectedIds.length === 3) {
      return { highlights: selectedIds.map(id => candidates.find(candidate => candidate.id === id).text), aiGenerated: true };
    }
  } catch (error) {
    console.error('AI innings highlight selection failed; using verified match facts:', error.message);
  }
  return { highlights: candidates.slice(0, 3).map(candidate => candidate.text), aiGenerated: false };
}
