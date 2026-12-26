import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import jwt from 'jsonwebtoken';
import WebSocket from 'ws';

process.env.NODE_ENV = 'test';
process.env.JWT_SECRET = 'krikbuzz-test-secret';
process.env.GROQ_API_KEY = '';

const { app, server } = await import('../src/index.js');
const { createUser, ensureMatch, getAllBalls, getMatch, saveBall } = await import('../src/database.js');
const { getScore, getInningsBalls, scoreForBucket } = await import('../src/domain.js');
const { initializeDemoMatch, simulateBall } = await import('../src/simulator.js');
const {
  getBattingTeamForInnings, getBowlerForOver, getMatchResult, getMaximumBowlerOvers,
  getPowerplay, isInningsComplete, isWicketAllowed, ODI_RULES
} = await import('../src/cricket-rules.js');

let baseUrl;
let token;
let user;

before(async () => {
  await initializeDemoMatch();
  await simulateBall('demo');
  await simulateBall('demo');
  await new Promise(resolve => server.listen(0, resolve));
  baseUrl = `http://127.0.0.1:${server.address().port}`;
});

after(async () => {
  await new Promise(resolve => server.close(resolve));
});

async function post(path, body, authToken) {
  return fetch(`${baseUrl}${path}`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      ...(authToken ? { Authorization: `Bearer ${authToken}` } : {})
    },
    body: JSON.stringify(body)
  });
}

async function patch(path, body, authToken) {
  return fetch(`${baseUrl}${path}`, {
    method: 'PATCH',
    headers: {
      'Content-Type': 'application/json',
      ...(authToken ? { Authorization: `Bearer ${authToken}` } : {})
    },
    body: JSON.stringify(body)
  });
}

test('health endpoint and fan signup/login contract', async () => {
  const health = await fetch(`${baseUrl}/api/health`);
  assert.deepEqual(await health.json(), { status: 'ok' });

  const email = `fan-${Date.now()}@example.test`;
  const signup = await post('/api/auth/signup', { email, password: 'secure-pass-123', name: 'Test Fan' });
  assert.equal(signup.status, 201);
  const signedUp = await signup.json();
  assert.equal(signedUp.user.role, 'fan');
  assert.ok(signedUp.token);
  token = signedUp.token;
  user = signedUp.user;

  const login = await post('/api/auth/login', { email, password: 'secure-pass-123' });
  assert.equal(login.status, 200);
  assert.equal((await login.json()).user.id, user.id);
  const forbidden = await post('/api/matches/demo/simulate', {}, token);
  assert.equal(forbidden.status, 403);
});

test('scorecard counts runs and wickets while overs count legal balls only', () => {
  const score = getScore([
    { innings: 1, runs: 4, extras: 0, wicket: false, legal: true },
    { innings: 1, runs: 0, extras: 1, wicket: false, legal: false },
    { innings: 1, runs: 0, extras: 0, wicket: true, legal: true }
  ]);
  assert.deepEqual(score, { runs: 5, wickets: 1, overs: '0.2', runRate: 15, legalBalls: 2 });
  assert.equal(scoreForBucket('6-10', 5), 3);
  assert.equal(scoreForBucket('0-5', 5), 10);
  assert.equal(scoreForBucket('0-5', 11), 0);
});

test('score calculations ignore deliveries beyond ten wickets or fifty overs', () => {
  const extraWickets = Array.from({ length: 12 }, (_, index) => ({
    seq: index + 1, innings: 1, runs: 1, extras: 0, wicket: true, legal: true
  }));
  const wicketLimited = getScore(extraWickets);
  assert.equal(wicketLimited.runs, 10);
  assert.equal(wicketLimited.wickets, 10);
  assert.equal(getInningsBalls(extraWickets).length, 10);

  const extraOvers = Array.from({ length: 306 }, (_, index) => ({
    seq: index + 1, innings: 1, runs: 1, extras: 0, wicket: false, legal: true
  }));
  const overLimited = getScore(extraOvers);
  assert.equal(overLimited.runs, 300);
  assert.equal(overLimited.legalBalls, 300);
  assert.equal(overLimited.overs, '50.0');

  const superOverWickets = Array.from({ length: 3 }, (_, index) => ({
    seq: index + 1, innings: 3, runs: 1, extras: 0, wicket: true, legal: true
  }));
  const superOverScore = getScore(superOverWickets, 3, ODI_RULES.superOverOvers, ODI_RULES.superOverMaxWickets);
  assert.equal(superOverScore.runs, 2);
  assert.equal(superOverScore.wickets, ODI_RULES.superOverMaxWickets);
  assert.equal(superOverScore.legalBalls, 2);
});

test('ODI rules define powerplays, bowler quotas, free-hit dismissals and innings limits', () => {
  assert.equal(getPowerplay(0).maxOutsideCircle, 2);
  assert.equal(getPowerplay(10).maxOutsideCircle, 4);
  assert.equal(getPowerplay(40).maxOutsideCircle, 5);
  assert.equal(getPowerplay(6, 32).phase, 1);
  assert.equal(getPowerplay(7, 32).phase, 2);
  assert.equal(getPowerplay(26, 32).phase, 3);
  assert.equal(getMaximumBowlerOvers(50), 10);
  assert.equal(getMaximumBowlerOvers(20), 4);
  assert.deepEqual(Array.from({ length: 10 }, (_, over) => getBowlerForOver(['A', 'B', 'C', 'D', 'E'], over)), ['A', 'B', 'C', 'D', 'E', 'A', 'B', 'C', 'D', 'E']);
  assert.throws(() => getBowlerForOver([], 0), RangeError);
  assert.equal(isWicketAllowed({ wicketType: 'caught', freeHit: true }), false);
  assert.equal(isWicketAllowed({ wicketType: 'run_out', freeHit: true }), true);
  assert.equal(isWicketAllowed({ wicketType: 'stumped', extraType: 'wide' }), true);
  assert.equal(isInningsComplete({ wickets: 10, legalBalls: 42 }), true);
  assert.equal(isInningsComplete({ wickets: 2, legalBalls: 120, oversLimit: 20 }), true);
  assert.equal(isInningsComplete({ wickets: 2, legalBalls: 10, target: 11, runs: 11 }), true);
  assert.equal(ODI_RULES.superOverOvers, 1);
  assert.equal(ODI_RULES.superOverMaxWickets, 2);
  assert.equal(isInningsComplete({ wickets: 2, legalBalls: 0, oversLimit: 1, maxWickets: 2 }), true);
  assert.equal(getBattingTeamForInnings({ battingFirst: 'IND' }, 1), 'IND');
  assert.equal(getBattingTeamForInnings({ battingFirst: 'IND', superOverNumber: 1 }, 3), 'AUS');
  assert.equal(getBattingTeamForInnings({ battingFirst: 'IND', superOverNumber: 2 }, 5), 'IND');
  assert.equal(getMatchResult({ runs: 199, wickets: 10, legalBalls: 110, oversLimit: 50, target: 200, battingTeam: 'AUS', fieldingTeam: 'IND' }), 'The ODI is tied.');
  assert.equal(getMatchResult({ runs: 199, wickets: 3, legalBalls: 300, oversLimit: 50, target: 200, battingTeam: 'AUS', fieldingTeam: 'IND' }), 'The ODI is tied.');
  assert.equal(getMatchResult({
    runs: 4, wickets: 1, legalBalls: 6, oversLimit: 1, maxWickets: 2,
    minimumOvers: 0, target: 5, battingTeam: 'IND', fieldingTeam: 'AUS', isSuperOver: true
  }), 'The Super Over is tied.');
  assert.equal(getMatchResult({
    runs: 5, wickets: 1, legalBalls: 4, oversLimit: 1, maxWickets: 2,
    minimumOvers: 0, target: 5, battingTeam: 'IND', fieldingTeam: 'AUS', isSuperOver: true
  }), 'IND won the Super Over by 1 wicket.');
  assert.equal(getMatchResult({ runs: 150, wickets: 4, legalBalls: 120, oversLimit: 20, target: 200, battingTeam: 'AUS', fieldingTeam: 'IND' }), 'IND won by 49 runs.');
  assert.equal(getMatchResult({ runs: 80, wickets: 4, legalBalls: 96, oversLimit: 16, target: 100, battingTeam: 'AUS', fieldingTeam: 'IND' }), 'No result: the second innings did not reach the 20-over minimum.');
});

test('ball history returns increasing sequences and supports since replay', async () => {
  const response = await fetch(`${baseUrl}/api/matches/demo/balls?since=0`);
  const data = await response.json();
  assert.equal(response.status, 200);
  assert.ok(data.balls.length >= 2);
  assert.ok(data.balls.every(ball => typeof ball.commentary === 'string' && ball.commentary.length > 0));
  assert.ok(data.balls.every(ball => typeof ball.batter === 'string' && typeof ball.bowler === 'string'));
  assert.deepEqual(data.balls.map(ball => ball.seq), [...data.balls.map(ball => ball.seq)].sort((a, b) => a - b));

  const afterFirst = await fetch(`${baseUrl}/api/matches/demo/balls?since=${data.balls[0].seq}`);
  const replay = await afterFirst.json();
  assert.ok(replay.balls.every(ball => ball.seq > data.balls[0].seq));
});

test('simulator starts the next innings after ten wickets or fifty overs', async () => {
  for (const [matchId, ballCount, wicket] of [
    ['wicket-limit-test', 10, true],
    ['over-limit-test', 300, false]
  ]) {
    await ensureMatch({
      _id: matchId,
      title: 'Limit test',
      home: 'IND',
      away: 'AUS',
      status: 'LIVE',
      innings: 1,
      target: null,
      updatedAt: new Date()
    });
    for (let index = 0; index < ballCount; index += 1) {
      await saveBall(matchId, {
        seq: index + 1,
        innings: 1,
        over: Math.floor(index / 6),
        ball: index % 6 + 1,
        runs: 0,
        extras: 0,
        wicket,
        legal: true,
        batter: 'Test batter',
        batterRuns: 0,
        bowler: 'Test bowler',
        commentary: 'Test delivery',
        timestamp: new Date()
      });
    }
    const { simulateBall } = await import('../src/simulator.js');
    const nextBall = await simulateBall(matchId);
    assert.equal(nextBall.innings, 2);
    const history = await getAllBalls(matchId);
    assert.equal(history.filter(ball => ball.innings === 1 && ball.wicket).length, wicket ? 10 : 0);
    assert.equal(history.filter(ball => ball.innings === 1 && ball.legal).length, wicket ? 10 : 300);
  }
});

test('a tied ODI plays repeated one-over Super Overs with two wickets and alternating batting order', async () => {
  const matchId = 'super-over-tie-test';
  await ensureMatch({
    _id: matchId,
    title: 'Super Over tie test',
    home: 'IND',
    away: 'AUS',
    status: 'LIVE',
    innings: 2,
    target: 1,
    oversLimit: ODI_RULES.maxOvers,
    wicketsLimit: ODI_RULES.maxWickets,
    superOverNumber: 0,
    battingFirst: 'IND',
    updatedAt: new Date()
  });
  let seq = 1;
  for (const innings of [1, 2]) {
    for (let index = 0; index < ODI_RULES.maxOvers * 6; index += 1) {
      await saveBall(matchId, {
        seq: seq++,
        innings,
        over: Math.floor(index / 6),
        oversLimit: ODI_RULES.maxOvers,
        wicketsLimit: ODI_RULES.maxWickets,
        superOverNumber: 0,
        battingTeam: innings === 1 ? 'IND' : 'AUS',
        ball: index % 6 + 1,
        runs: 0,
        extras: 0,
        wicket: false,
        legal: true,
        batter: 'Test batter',
        batterRuns: 0,
        bowler: 'Test bowler',
        commentary: 'Test delivery',
        timestamp: new Date()
      });
    }
  }

  const simulateDotBall = async () => {
    const originalRandom = Math.random;
    const rolls = [0.2, 0.1, 0.1];
    let rollIndex = 0;
    Math.random = () => rolls[rollIndex++ % rolls.length];
    try {
      return await simulateBall(matchId);
    } finally {
      Math.random = originalRandom;
    }
  };

  const firstSuperOverBall = await simulateDotBall();
  assert.equal(firstSuperOverBall.innings, 3);
  assert.equal(firstSuperOverBall.superOverNumber, 1);
  assert.equal(firstSuperOverBall.oversLimit, ODI_RULES.superOverOvers);
  assert.equal(firstSuperOverBall.wicketsLimit, ODI_RULES.superOverMaxWickets);
  assert.equal(firstSuperOverBall.battingTeam, 'AUS');

  for (let innings of [3, 4]) {
    const battingTeam = innings === 3 ? 'AUS' : 'IND';
    for (let ball = 2; ball <= 6; ball += 1) {
      await saveBall(matchId, {
        seq: seq++,
        innings,
        over: 0,
        oversLimit: ODI_RULES.superOverOvers,
        wicketsLimit: ODI_RULES.superOverMaxWickets,
        superOverNumber: 1,
        battingTeam,
        ball,
        runs: 0,
        extras: 0,
        wicket: false,
        legal: true,
        batter: 'Test batter',
        batterRuns: 0,
        bowler: 'Test bowler',
        commentary: 'Test delivery',
        timestamp: new Date()
      });
    }
    const nextBall = await simulateDotBall();
    if (innings === 3) {
      assert.equal(nextBall.innings, 4);
      assert.equal(nextBall.battingTeam, 'IND');
    } else {
      const match = await getMatch(matchId);
      assert.equal(nextBall.innings, 5);
      assert.equal(nextBall.superOverNumber, 2);
      assert.equal(nextBall.battingTeam, 'IND');
      assert.equal(match.oversLimit, ODI_RULES.superOverOvers);
      assert.equal(match.wicketsLimit, ODI_RULES.superOverMaxWickets);
    }
  }
});

test('simulated ODI rotates strike, alternates bowlers, observes quotas and powerplays', async () => {
  await ensureMatch({
    _id: 'full-odi-rules-test',
    title: 'ODI rules test',
    home: 'IND',
    away: 'AUS',
    status: 'LIVE',
    innings: 1,
    target: null,
    oversLimit: 50,
    battingFirst: 'IND',
    updatedAt: new Date()
  });
  const originalRandom = Math.random;
  Math.random = () => 0.6;
  try {
    for (let index = 0; index < 300; index += 1) await simulateBall('full-odi-rules-test');
  } finally {
    Math.random = originalRandom;
  }

  const balls = await getAllBalls('full-odi-rules-test');
  const firstInnings = balls.filter(ball => ball.innings === 1);
  assert.equal(firstInnings.length, 300);
  assert.equal(firstInnings[0].striker, 'A. Sharma');
  assert.equal(firstInnings[1].striker, 'V. Kohli');
  assert.equal(firstInnings[0].nextStriker, 'V. Kohli');
  assert.equal(firstInnings[0].nextNonStriker, 'A. Sharma');
  assert.equal(firstInnings[0].powerplay, 1);
  assert.equal(firstInnings[60].powerplay, 2);
  assert.equal(firstInnings[240].powerplay, 3);
  assert.equal(firstInnings[198].matchBall, 'B');
  assert.equal(firstInnings[204].matchBall, 'A');

  const overBowlers = new Map();
  for (const ball of firstInnings) overBowlers.set(ball.over, ball.bowler);
  const oversByBowler = new Map();
  for (const [over, bowler] of overBowlers) {
    assert.notEqual(bowler, overBowlers.get(over - 1));
    oversByBowler.set(bowler, (oversByBowler.get(bowler) || 0) + 1);
  }
  assert.equal(oversByBowler.size, 5);
  assert.ok([...oversByBowler.values()].every(overs => overs <= 10));
});

test('simulator repairs legacy bowler assignments that would exhaust the quota early', async () => {
  const matchId = 'legacy-bowler-schedule-test';
  const bowlers = ['P. Cummins', 'M. Starc', 'J. Hazlewood', 'A. Zampa', 'M. Marsh'];
  await ensureMatch({
    _id: matchId,
    title: 'Legacy schedule test',
    home: 'IND',
    away: 'AUS',
    status: 'LIVE',
    innings: 1,
    target: null,
    oversLimit: 50,
    battingFirst: 'IND',
    updatedAt: new Date()
  });
  for (let index = 0; index < 270; index += 1) {
    const over = Math.floor(index / 6);
    await saveBall(matchId, {
      seq: index + 1,
      innings: 1,
      over,
      ball: index % 6 + 1,
      runs: 0,
      extras: 0,
      wicket: false,
      legal: true,
      batter: 'Test batter',
      batterRuns: 0,
      bowler: bowlers[Math.min(Math.floor(over / 10), 4)],
      commentary: 'Test delivery',
      timestamp: new Date()
    });
  }

  const nextBall = await simulateBall(matchId);
  assert.equal(nextBall.over, 45);
  const balls = await getAllBalls(matchId);
  for (const ball of balls) {
    assert.equal(ball.bowler, getBowlerForOver(bowlers, ball.over));
  }
});

test('admins can enable or disable AI commentary for a match', async () => {
  const admin = await createUser({
    email: `commentary-admin-${Date.now()}@example.test`,
    name: 'Commentary Admin',
    passwordHash: 'test-only',
    role: 'admin'
  });
  const adminToken = jwt.sign({ sub: String(admin._id), role: 'admin' }, process.env.JWT_SECRET);
  await ensureMatch({
    _id: 'commentary-toggle-test',
    title: 'Commentary test',
    home: 'IND',
    away: 'AUS',
    status: 'LIVE',
    innings: 1,
    oversLimit: 50,
    wicketsLimit: 10,
    aiCommentaryEnabled: true,
    battingFirst: 'IND',
    updatedAt: new Date()
  });

  const disabled = await patch('/api/matches/commentary-toggle-test/ai-commentary', {
    enabled: false
  }, adminToken);
  assert.equal(disabled.status, 200);
  assert.equal((await disabled.json()).enabled, false);
  assert.equal((await getMatch('commentary-toggle-test')).aiCommentaryEnabled, false);

  const enabled = await patch('/api/matches/commentary-toggle-test/ai-commentary', {
    enabled: true
  }, adminToken);
  assert.equal(enabled.status, 200);
  assert.equal((await enabled.json()).enabled, true);
});

test('admins can apply manual DLS revisions and DRS decisions with review limits', async () => {
  const admin = await createUser({
    email: `rules-admin-${Date.now()}@example.test`,
    name: 'Rules Admin',
    passwordHash: 'test-only',
    role: 'admin'
  });
  const adminToken = jwt.sign({ sub: String(admin._id), role: 'admin' }, process.env.JWT_SECRET);

  await ensureMatch({
    _id: 'dls-event-test', title: 'DLS test', home: 'IND', away: 'AUS', status: 'LIVE',
    innings: 2, target: 100, oversLimit: 50, battingFirst: 'IND', updatedAt: new Date()
  });
  const dls = await post('/api/matches/dls-event-test/rules-events', {
    type: 'dls_revision', oversLimit: 40, target: 90
  }, adminToken);
  assert.equal(dls.status, 201);
  assert.equal((await getMatch('dls-event-test')).target, 90);
  assert.equal((await getMatch('dls-event-test')).oversLimit, 40);

  await ensureMatch({
    _id: 'drs-event-test', title: 'DRS test', home: 'IND', away: 'AUS', status: 'LIVE',
    innings: 1, target: null, oversLimit: 50, battingFirst: 'IND', updatedAt: new Date()
  });
  for (let seq = 1; seq <= 4; seq += 1) {
    await saveBall('drs-event-test', {
      seq, innings: 1, over: 0, oversLimit: 50, ball: seq, runs: 0, extras: 0,
      wicket: false, legal: true, batter: 'Test batter', batterRuns: 0, striker: 'Test batter',
      bowler: 'Test bowler', commentary: 'Test delivery', timestamp: new Date()
    });
  }
  const successful = await post('/api/matches/drs-event-test/rules-events', {
    type: 'drs_review', ballSeq: 1, team: 'AUS', outcome: 'overturned', wicketType: 'bowled'
  }, adminToken);
  assert.equal(successful.status, 201);
  assert.equal((await getAllBalls('drs-event-test'))[0].wicket, true);

  for (const ballSeq of [2, 3]) {
    const response = await post('/api/matches/drs-event-test/rules-events', {
      type: 'drs_review', ballSeq, team: 'AUS', outcome: 'upheld'
    }, adminToken);
    assert.equal(response.status, 201);
  }
  const exhausted = await post('/api/matches/drs-event-test/rules-events', {
    type: 'drs_review', ballSeq: 4, team: 'AUS', outcome: 'upheld'
  }, adminToken);
  assert.equal(exhausted.status, 409);
});

test('WebSocket sends missed deliveries in sequence order', async () => {
  const expected = await getAllBalls('demo');
  const url = `${baseUrl.replace('http:', 'ws:')}/ws?matchId=demo&since=0`;
  const socket = new WebSocket(url);
  const received = await new Promise((resolve, reject) => {
    const messages = [];
    const timeout = setTimeout(() => reject(new Error('Timed out waiting for replay.')), 4000);
    socket.on('message', raw => {
      const message = JSON.parse(raw.toString());
      if (message.type !== 'ball') return;
      messages.push(message);
      if (messages.length === expected.length) {
        clearTimeout(timeout);
        socket.close();
        resolve(messages);
      }
    });
    socket.on('error', reject);
  });
  assert.deepEqual(received.map(ball => ball.seq), expected.map(ball => ball.seq));
});

test('WebSocket fans each live ball out to fifty connected clients within one second', async () => {
  const history = await getAllBalls('demo');
  const since = history.at(-1)?.seq || 0;
  const sockets = Array.from({ length: 50 }, () => new WebSocket(
    `${baseUrl.replace('http:', 'ws:')}/ws?matchId=demo&since=${since}`
  ));
  try {
    await Promise.all(sockets.map(socket => new Promise((resolve, reject) => {
      const timeout = setTimeout(() => reject(new Error('Timed out waiting for a fan WebSocket to connect.')), 3000);
      socket.once('open', () => {
        clearTimeout(timeout);
        resolve();
      });
      socket.once('error', error => {
        clearTimeout(timeout);
        reject(error);
      });
    })));

    const expectedSeq = since + 1;
    const startedAt = performance.now();
    const deliveries = sockets.map(socket => new Promise((resolve, reject) => {
      const timeout = setTimeout(() => reject(new Error('A fan did not receive the live ball within one second.')), 1000);
      const onMessage = raw => {
        const message = JSON.parse(raw.toString());
        if (message.type !== 'ball' || message.seq !== expectedSeq) return;
        clearTimeout(timeout);
        socket.off('message', onMessage);
        resolve(message);
      };
      socket.on('message', onMessage);
    }));

    const simulated = await simulateBall('demo');
    assert.equal(simulated.seq, expectedSeq);
    const received = await Promise.all(deliveries);
    assert.ok(performance.now() - startedAt < 1000);
    assert.ok(received.every(ball => ball.seq === expectedSeq));
  } finally {
    for (const socket of sockets) socket.close();
  }
});

test('predictions are authenticated, unique per over, and leaderboard is readable', async () => {
  const balls = await getAllBalls('demo');
  const score = getScore(balls);
  const currentOver = Math.floor(score.legalBalls / 6);
  const currentStarted = balls.some(ball => ball.innings === 1 && ball.over === currentOver);
  const over = currentOver + (currentStarted ? 1 : 0);
  const path = '/api/matches/demo/predictions';
  const payload = { innings: 1, over, bucket: '6-10' };
  if (currentStarted) {
    const locked = await post(path, { innings: 1, over: currentOver, bucket: '0-5' }, token);
    assert.equal(locked.status, 409);
  }
  const response = await post(path, payload, token);
  assert.equal(response.status, 201);
  const duplicate = await post(path, payload, token);
  assert.equal(duplicate.status, 409);

  const leaderboard = await fetch(`${baseUrl}/api/matches/demo/leaderboard`);
  assert.equal(leaderboard.status, 200);
  assert.equal((await leaderboard.json()).leaderboard[0].name, user.name);
});

test('chat is persisted and limited to five messages per ten seconds', async () => {
  const first = await post('/api/matches/demo/chat', { text: 'What a match!' }, token);
  assert.equal(first.status, 201);
  const abusive = await post('/api/matches/demo/chat', { text: 'I hope you kill yourself' }, token);
  assert.equal(abusive.status, 422);
  for (let index = 0; index < 4; index += 1) {
    const response = await post('/api/matches/demo/chat', { text: `Go team ${index}` }, token);
    assert.equal(response.status, 201);
  }
  const limited = await post('/api/matches/demo/chat', { text: 'One more cheer' }, token);
  assert.equal(limited.status, 429);
});

test('Ask the match answers score questions from stored deliveries and declines unknown stats', async () => {
  const score = getScore(await getAllBalls('demo'));
  const response = await post('/api/matches/demo/ask', { question: 'What is the current score?' });
  const data = await response.json();
  assert.equal(response.status, 200);
  assert.ok(data.answer.includes(`${score.runs}/${score.wickets}`));

  const unknown = await post('/api/matches/demo/ask', { question: 'Will India win?' });
  assert.match((await unknown.json()).answer, /only answer questions supported by the stored match feed/i);
});
