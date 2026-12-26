import dotenv from 'dotenv';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import bcrypt from 'bcryptjs';
import cors from 'cors';
import express from 'express';
import jwt from 'jsonwebtoken';
import {
  connectDatabase, createUser, findUserByEmail, findUserById, getAllBalls, getBalls,
  getLeaderboard, getMatch, getMatches, getPredictionsForOver, getRecentChat, getRuleEvents,
  saveChatMessage, savePrediction, saveRuleEvent, updateBallResult, updateMatch
} from './database.js';
import { classifyMatchQuestion, moderateMessage } from './ai.js';
import { getInningsBalls, getScore, getTopScorer } from './domain.js';
import {
  getBattingTeamForInnings, isInningsComplete, isWicketAllowed, ODI_RULES
} from './cricket-rules.js';
import { attachRealtime, broadcast, waitForRealtime } from './realtime.js';
import { initializeDemoMatch, simulateBall, startSimulator } from './simulator.js';

const serverDirectory = path.dirname(fileURLToPath(import.meta.url));
dotenv.config({ path: path.resolve(serverDirectory, '../../.env') });
dotenv.config({ path: path.resolve(serverDirectory, '../.env') });

const app = express();
const server = http.createServer(app);
const PORT = Number(process.env.PORT) || 4000;
const JWT_SECRET = process.env.JWT_SECRET || 'local-development-secret-change-me';
const chatWindows = new Map();
const buckets = ['0-5', '6-10', '11+'];

if (!process.env.JWT_SECRET) console.warn('JWT_SECRET is not set; using a local development secret.');
if (process.env.GROQ_API_KEY) console.log('Groq commentary and AI moderation enabled.');
if (process.env.NODE_ENV === 'production' && !process.env.JWT_SECRET) {
  throw new Error('JWT_SECRET must be set in production.');
}

app.use(cors({
  origin: process.env.CLIENT_ORIGIN
    ? process.env.CLIENT_ORIGIN.split(',').map(origin => origin.trim())
    : 'http://localhost:5173'
}));
app.use(express.json({ limit: '32kb' }));
app.disable('x-powered-by');

function publicUser(user) {
  return { id: String(user._id), name: user.name, email: user.email, role: user.role };
}

function issueToken(user) {
  return jwt.sign({ sub: String(user._id), role: user.role }, JWT_SECRET, { expiresIn: '7d' });
}

async function authenticate(req, res, next) {
  const header = req.get('authorization') || '';
  const token = header.startsWith('Bearer ') ? header.slice(7) : '';
  if (!token) return res.status(401).json({ error: 'Authentication required.' });
  let claims;
  try {
    claims = jwt.verify(token, JWT_SECRET);
  } catch {
    return res.status(401).json({ error: 'Invalid or expired token.' });
  }
  try {
    const user = await findUserById(claims.sub);
    if (!user) return res.status(401).json({ error: 'Account no longer exists.' });
    req.user = user;
    return next();
  } catch (error) {
    return next(error);
  }
}

function requireFan(req, res, next) {
  if (!req.user || !['fan', 'admin'].includes(req.user.role)) return res.status(403).json({ error: 'Fan access required.' });
  return next();
}

function requireAdmin(req, res, next) {
  if (req.user?.role !== 'admin') return res.status(403).json({ error: 'Admin access required.' });
  return next();
}

function validMatchId(req, res, next) {
  if (!/^[\w-]{1,80}$/.test(req.params.id)) return res.status(400).json({ error: 'Invalid match id.' });
  return next();
}

async function ensureAdmin() {
  const { ADMIN_EMAIL, ADMIN_PASSWORD, ADMIN_NAME } = process.env;
  if (!ADMIN_EMAIL || !ADMIN_PASSWORD) return;
  const email = ADMIN_EMAIL.toLowerCase();
  const existing = await findUserByEmail(email);
  if (existing) return;
  await createUser({
    email,
    name: ADMIN_NAME || 'Krikbuzz Admin',
    passwordHash: await bcrypt.hash(ADMIN_PASSWORD, 12),
    role: 'admin'
  });
  console.log(`Seeded admin account for ${email}.`);
}

app.get('/api/health', (_req, res) => res.json({ status: 'ok' }));

app.post('/api/auth/signup', async (req, res, next) => {
  try {
    const { email, password, name } = req.body ?? {};
    if (typeof name !== 'string' || name.trim().length < 1 || name.trim().length > 50) {
      return res.status(400).json({ error: 'Name must be between 1 and 50 characters.' });
    }
    if (typeof email !== 'string' || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || email.length > 254) {
      return res.status(400).json({ error: 'A valid email address is required.' });
    }
    if (typeof password !== 'string' || password.length < 8 || password.length > 128) {
      return res.status(400).json({ error: 'Password must be between 8 and 128 characters.' });
    }
    if (await findUserByEmail(email)) return res.status(409).json({ error: 'An account with that email already exists.' });
    const user = await createUser({
      email: email.toLowerCase(),
      name: name.trim(),
      passwordHash: await bcrypt.hash(password, 12),
      role: 'fan'
    });
    return res.status(201).json({ token: issueToken(user), user: publicUser(user) });
  } catch (error) {
    if (error.code === 11000) return res.status(409).json({ error: 'An account with that email already exists.' });
    return next(error);
  }
});

app.post('/api/auth/login', async (req, res, next) => {
  try {
    const { email, password } = req.body ?? {};
    if (typeof email !== 'string' || typeof password !== 'string') {
      return res.status(400).json({ error: 'Email and password are required.' });
    }
    const user = await findUserByEmail(email);
    if (!user || !(await bcrypt.compare(password, user.passwordHash))) {
      return res.status(401).json({ error: 'Email or password is incorrect.' });
    }
    return res.json({ token: issueToken(user), user: publicUser(user) });
  } catch (error) {
    return next(error);
  }
});

app.get('/api/matches', async (_req, res, next) => {
  try {
    const matches = await getMatches();
    const hydrated = await Promise.all(matches.map(async match => {
      const balls = await getAllBalls(match._id);
      return {
        ...match,
        score: getScore(
          balls,
          match.innings || 1,
          match.oversLimit || ODI_RULES.maxOvers,
          match.wicketsLimit || ODI_RULES.maxWickets
        )
      };
    }));
    return res.json({ matches: hydrated });
  } catch (error) {
    return next(error);
  }
});

app.get('/api/matches/:id/balls', validMatchId, async (req, res, next) => {
  try {
    const since = req.query.since === undefined ? 0 : Number(req.query.since);
    if (!Number.isSafeInteger(since) || since < 0) return res.status(400).json({ error: 'since must be a non-negative integer.' });
    return res.json({ balls: await getBalls(req.params.id, since) });
  } catch (error) {
    return next(error);
  }
});

app.get('/api/matches/:id/leaderboard', validMatchId, async (req, res, next) => {
  try {
    return res.json({ leaderboard: await getLeaderboard(req.params.id) });
  } catch (error) {
    return next(error);
  }
});

app.post('/api/matches/:id/predictions', validMatchId, authenticate, requireFan, async (req, res, next) => {
  try {
    const { innings, over, bucket } = req.body ?? {};
    if (!Number.isSafeInteger(innings) || innings < 1 || !Number.isSafeInteger(over) || over < 0 || !buckets.includes(bucket)) {
      return res.status(400).json({ error: 'Provide a valid innings, over and bucket (0-5, 6-10 or 11+).' });
    }
    const match = await getMatch(req.params.id);
    if (!match) return res.status(404).json({ error: 'Match not found.' });
    if (innings !== (match.innings || 1)) return res.status(409).json({ error: 'Predictions are only open for the current innings.' });
    const allBalls = await getAllBalls(req.params.id);
    const inningsBalls = getInningsBalls(
      allBalls,
      innings,
      match.oversLimit || ODI_RULES.maxOvers,
      match.wicketsLimit || ODI_RULES.maxWickets
    );
    const currentScore = getScore(
      allBalls,
      innings,
      match.oversLimit || ODI_RULES.maxOvers,
      match.wicketsLimit || ODI_RULES.maxWickets
    );
    if (isInningsComplete({
      wickets: currentScore.wickets,
      legalBalls: currentScore.legalBalls,
      oversLimit: match.oversLimit || ODI_RULES.maxOvers,
      maxWickets: match.wicketsLimit || ODI_RULES.maxWickets,
      target: (innings - 1) % 2 === 1 ? match.target : undefined,
      runs: currentScore.runs
    })) {
      return res.status(409).json({ error: 'This innings has ended; predictions are closed.' });
    }
    const currentOver = Math.floor(inningsBalls.filter(ball => ball.legal).length / 6);
    const currentOverStarted = inningsBalls.some(ball => ball.over === currentOver);
    const openOver = currentOverStarted ? currentOver + 1 : currentOver;
    if (over !== openOver) return res.status(409).json({ error: `Predictions are open for over ${openOver} only.` });
    const existing = await getPredictionsForOver(req.params.id, innings, over);
    if (existing.some(item => item.userId === String(req.user._id))) {
      return res.status(409).json({ error: 'You have already predicted this over.' });
    }
    const prediction = await savePrediction({
      matchId: req.params.id,
      userId: String(req.user._id),
      userName: req.user.name,
      innings,
      over,
      bucket,
      points: 0,
      scored: false
    });
    return res.status(201).json({ prediction });
  } catch (error) {
    if (error.code === 11000) return res.status(409).json({ error: 'You have already predicted this over.' });
    return next(error);
  }
});

app.get('/api/matches/:id/chat', validMatchId, async (req, res, next) => {
  try {
    if (!(await getMatch(req.params.id))) return res.status(404).json({ error: 'Match not found.' });
    return res.json({ messages: await getRecentChat(req.params.id) });
  } catch (error) {
    return next(error);
  }
});

app.post('/api/matches/:id/chat', validMatchId, authenticate, requireFan, async (req, res, next) => {
  try {
    if (!(await getMatch(req.params.id))) return res.status(404).json({ error: 'Match not found.' });
    const text = typeof req.body?.text === 'string' ? req.body.text.trim() : '';
    if (!text || text.length > 280) return res.status(400).json({ error: 'Message must be between 1 and 280 characters.' });
    const now = Date.now();
    const sentAt = (chatWindows.get(String(req.user._id)) ?? []).filter(time => now - time < 10000);
    if (sentAt.length >= 5) return res.status(429).json({ error: 'Slow down — you can send 5 messages every 10 seconds.' });
    if (!(await moderateMessage(text))) return res.status(422).json({ error: 'That message was blocked by chat moderation.' });
    sentAt.push(now);
    chatWindows.set(String(req.user._id), sentAt);
    const message = await saveChatMessage({
      matchId: req.params.id,
      userId: String(req.user._id),
      userName: req.user.name,
      text,
      timestamp: new Date()
    });
    broadcast(req.params.id, { type: 'chat', message });
    return res.status(201).json({ message });
  } catch (error) {
    return next(error);
  }
});

app.post('/api/matches/:id/ask', validMatchId, async (req, res, next) => {
  try {
    const question = typeof req.body?.question === 'string' ? req.body.question.trim().slice(0, 500) : '';
    if (!question) return res.status(400).json({ error: 'Question is required.' });
    const match = await getMatch(req.params.id);
    if (!match) return res.status(404).json({ error: 'Match not found.' });
    const balls = await getAllBalls(req.params.id);
    const innings = match.innings || 1;
    const score = getScore(
      balls,
      innings,
      match.oversLimit || ODI_RULES.maxOvers,
      match.wicketsLimit || ODI_RULES.maxWickets
    );
    const aiIntent = await classifyMatchQuestion(question);
    const intent = aiIntent || (
      /top scorer|most runs|highest scorer|leading scorer/i.test(question) ? 'top_scorer'
        : /run rate|runs per over/i.test(question) ? 'run_rate'
          : /overs?|legal balls/i.test(question) ? 'overs'
            : /wickets?|outs?/i.test(question) ? 'wickets'
              : /score|how many runs|total runs/i.test(question) ? 'score' : 'unsupported'
    );
    let answer;
    if (intent === 'top_scorer') {
      const top = getTopScorer(
        balls,
        innings,
        match.oversLimit || ODI_RULES.maxOvers,
        match.wicketsLimit || ODI_RULES.maxWickets
      );
      answer = top
        ? `${top[0]} is the top scorer with ${top[1]} runs.`
        : 'I cannot answer that yet: the stored ball data does not include a batter score.';
    } else if (intent === 'run_rate') {
      answer = `The current run rate is ${score.runRate.toFixed(2)} runs per over, based on ${score.legalBalls} legal deliveries.`;
    } else if (intent === 'overs') {
      answer = `${score.overs} overs have been bowled (${score.legalBalls} legal deliveries).`;
    } else if (intent === 'wickets') {
      answer = `${score.wickets} wicket${score.wickets === 1 ? '' : 's'} have fallen in the current innings.`;
    } else if (intent === 'score') {
      const battingFirst = match.battingFirst || 'IND';
      const battingTeam = getBattingTeamForInnings(match, innings);
      answer = `${battingTeam} are ${score.runs}/${score.wickets} after ${score.overs} overs.`;
    } else {
      answer = 'I can only answer questions supported by the stored match feed, such as the current score, wickets, overs, run rate, or top scorer.';
    }
    return res.json({ answer });
  } catch (error) {
    return next(error);
  }
});

app.post('/api/matches/:id/simulate', validMatchId, authenticate, requireAdmin, async (req, res, next) => {
  try {
    const ball = await simulateBall(req.params.id);
    return res.status(201).json({ ball });
  } catch (error) {
    return next(error);
  }
});

app.patch('/api/matches/:id/ai-commentary', validMatchId, authenticate, requireAdmin, async (req, res, next) => {
  try {
    if (typeof req.body?.enabled !== 'boolean') {
      return res.status(400).json({ error: 'enabled must be a boolean.' });
    }
    const match = await updateMatch(req.params.id, {
      aiCommentaryEnabled: req.body.enabled,
      updatedAt: new Date()
    });
    if (!match) return res.status(404).json({ error: 'Match not found.' });
    broadcast(req.params.id, {
      type: 'ai_commentary_setting',
      enabled: req.body.enabled
    });
    return res.json({ enabled: req.body.enabled });
  } catch (error) {
    return next(error);
  }
});

app.post('/api/matches/:id/rules-events', validMatchId, authenticate, requireAdmin, async (req, res, next) => {
  try {
    const match = await getMatch(req.params.id);
    if (!match) return res.status(404).json({ error: 'Match not found.' });
    const innings = match.innings || 1;
    const allBalls = await getAllBalls(req.params.id);
    const inningsBalls = getInningsBalls(
      allBalls,
      innings,
      match.oversLimit || ODI_RULES.maxOvers,
      match.wicketsLimit || ODI_RULES.maxWickets
    );
    const type = req.body?.type;

    if (type === 'dls_revision') {
      if (match.superOverNumber > 0) {
        return res.status(409).json({ error: 'DLS revisions are not applied to a Super Over.' });
      }
      const oversLimit = req.body?.oversLimit;
      const target = req.body?.target;
      if (!Number.isSafeInteger(oversLimit) || oversLimit < 1 || oversLimit > ODI_RULES.maxOvers) {
        return res.status(400).json({ error: 'oversLimit must be an integer from 1 to 50.' });
      }
      const legalBalls = inningsBalls.filter(ball => ball.legal).length;
      if (oversLimit * 6 < legalBalls) {
        return res.status(409).json({ error: 'The revised overs limit cannot be less than the legal balls already bowled.' });
      }
      if ((innings - 1) % 2 === 1 && (!Number.isSafeInteger(target) || target < 1)) {
        return res.status(400).json({ error: 'A DLS target is required for the second innings.' });
      }
      const updatedMatch = await updateMatch(req.params.id, {
        oversLimit,
        ...((innings - 1) % 2 === 1 ? { target } : {})
      });
      const event = await saveRuleEvent({
        matchId: req.params.id,
        innings,
        type,
        details: { oversLimit, target: (innings - 1) % 2 === 1 ? target : null },
        timestamp: new Date()
      });
      broadcast(req.params.id, { type: 'rules_event', event });
      return res.status(201).json({ event, match: updatedMatch });
    }

    if (type === 'drs_review') {
      const { ballSeq, team, outcome, wicketType, dismissedBatter } = req.body ?? {};
      if (!Number.isSafeInteger(ballSeq) || ballSeq < 1 || !['IND', 'AUS'].includes(team) || !['upheld', 'overturned'].includes(outcome)) {
        return res.status(400).json({ error: 'Provide ballSeq, reviewing team and an upheld/overturned outcome.' });
      }
      const ball = allBalls.find(item => item.seq === ballSeq && item.innings === innings);
      if (!ball) return res.status(404).json({ error: 'Ball not found in the current innings.' });
      const battingFirst = match.battingFirst || 'IND';
      const battingTeam = getBattingTeamForInnings(match, innings);
      const fieldingTeam = battingTeam === 'IND' ? 'AUS' : 'IND';
      const expectedReviewer = ball.wicket ? battingTeam : fieldingTeam;
      if (team !== expectedReviewer) {
        return res.status(409).json({ error: `The ${expectedReviewer} may review this umpire decision.` });
      }
      const ruleEvents = await getRuleEvents(req.params.id);
      if (ruleEvents.some(event => event.type === 'drs_review' && event.ballSeq === ballSeq)) {
        return res.status(409).json({ error: 'This delivery has already had a DRS review.' });
      }
      const unsuccessfulReviews = ruleEvents.filter(event =>
        event.type === 'drs_review' && event.innings === innings
        && event.team === team && event.outcome === 'upheld'
      ).length;
      if (outcome === 'upheld' && unsuccessfulReviews >= 2) {
        return res.status(409).json({ error: 'That team has used both unsuccessful reviews for this innings.' });
      }
      const finalWicket = outcome === 'overturned' ? !ball.wicket : ball.wicket;
      if (finalWicket && outcome === 'overturned') {
        const dismissalTypes = ['bowled', 'caught', 'lbw', 'stumped', 'run_out', 'hit_wicket', 'hit_ball_twice', 'obstructing_field'];
        if (!dismissalTypes.includes(wicketType)) {
          return res.status(400).json({ error: 'A valid wicketType is required when a review overturns a not-out decision.' });
        }
        if (!isWicketAllowed({ wicketType, extraType: ball.extraType, freeHit: ball.freeHit })) {
          return res.status(400).json({ error: 'That dismissal is not allowed on this delivery.' });
        }
      }
      const correction = outcome === 'overturned'
        ? await updateBallResult(req.params.id, ballSeq, {
          wicket: finalWicket,
          wicketType: finalWicket ? wicketType : null,
          dismissedBatter: finalWicket ? (dismissedBatter || ball.striker || ball.batter) : null,
          commentary: `DRS overturned the original decision. ${finalWicket ? 'Wicket stands.' : 'The batter is not out.'}`,
          commentaryLocked: true
        })
        : ball;
      const event = await saveRuleEvent({
        matchId: req.params.id,
        innings,
        type,
        team,
        ballSeq,
        outcome,
        details: { originalWicket: ball.wicket, finalWicket },
        timestamp: new Date()
      });
      if (outcome === 'overturned') broadcast(req.params.id, { type: 'ball_correction', ball: correction });
      broadcast(req.params.id, { type: 'rules_event', event });
      return res.status(201).json({ event, ball: correction });
    }

    return res.status(400).json({ error: 'Supported manual events are dls_revision and drs_review.' });
  } catch (error) {
    return next(error);
  }
});

if (process.env.NODE_ENV === 'production') {
  const clientDist = path.resolve(serverDirectory, '../../client/dist');
  app.use(express.static(clientDist));
  app.get('*', (req, res) => {
    if (req.path.startsWith('/api/')) return res.status(404).json({ error: 'API route not found.' });
    return res.sendFile(path.join(clientDist, 'index.html'));
  });
}

app.use((error, _req, res, _next) => {
  console.error(error);
  if (res.headersSent) return;
  return res.status(500).json({ error: 'An unexpected server error occurred.' });
});

attachRealtime(server);

async function start() {
  await connectDatabase();
  await ensureAdmin();
  await initializeDemoMatch();
  await waitForRealtime();
  server.listen(PORT, () => {
    console.log(`Krikbuzz API + WebSocket listening on http://localhost:${PORT}`);
  });
  if (process.env.SIMULATOR_ENABLED !== 'false') startSimulator();
}

if (process.env.NODE_ENV !== 'test') {
  start().catch(error => {
    console.error('Server startup failed:', error);
    process.exitCode = 1;
  });
}

export { app, server };
