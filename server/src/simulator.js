import {
  ensureMatch, getAllBalls, getNextSequence, saveBall,
  scorePredictions, updateBallCommentary, updateBowlerAssignments, updateMatch
} from './database.js';
import { fallbackCommentary, generateCommentary, selectInningsHighlights } from './ai.js';
import { getInningsBalls, getScore, getTopScorer } from './domain.js';
import {
  getBattingTeamForInnings, getBowlerForOver, getMatchResult, getPowerplay,
  isInningsComplete, isWicketAllowed, ODI_RULES
} from './cricket-rules.js';
import { broadcast } from './realtime.js';

const teams = {
  IND: {
    batters: ['A. Sharma', 'V. Kohli', 'S. Iyer', 'K. Rahul', 'H. Pandya', 'R. Jadeja', 'A. Patel', 'K. Yadav', 'J. Bumrah', 'M. Siraj', 'M. Shami'],
    bowlers: ['J. Bumrah', 'M. Siraj', 'K. Yadav', 'R. Jadeja', 'H. Pandya']
  },
  AUS: {
    batters: ['T. Head', 'D. Warner', 'S. Smith', 'M. Labuschagne', 'G. Maxwell', 'M. Marsh', 'A. Carey', 'P. Cummins', 'M. Starc', 'J. Hazlewood', 'A. Zampa'],
    bowlers: ['P. Cummins', 'M. Starc', 'J. Hazlewood', 'A. Zampa', 'M. Marsh']
  }
};

export async function initializeDemoMatch() {
  const tossWinner = Math.random() < 0.5 ? 'IND' : 'AUS';
  const tossDecision = Math.random() < 0.5 ? 'bat' : 'bowl';
  const battingFirst = tossDecision === 'bat' ? tossWinner : tossWinner === 'IND' ? 'AUS' : 'IND';
  await ensureMatch({
    _id: 'demo',
    title: 'India vs Australia',
    home: 'IND',
    away: 'AUS',
    status: 'LIVE',
    innings: 1,
    target: null,
    oversLimit: ODI_RULES.maxOvers,
    wicketsLimit: ODI_RULES.maxWickets,
    superOverNumber: 0,
    tossWinner,
    tossDecision,
    battingFirst,
    updatedAt: new Date()
  });
}

function drawRuns() {
  const roll = Math.random();
  if (roll < 0.48) return { runs: 0, runsCompleted: 0 };
  if (roll < 0.70) return { runs: 1, runsCompleted: 1 };
  if (roll < 0.84) return { runs: 2, runsCompleted: 2 };
  if (roll < 0.89) return { runs: 3, runsCompleted: 3 };
  if (roll < 0.97) return { runs: 4, runsCompleted: 0 };
  return { runs: 6, runsCompleted: 0 };
}

function drawWicketType(extraType, freeHit) {
  const candidates = freeHit || extraType === 'no_ball'
    ? ['run_out']
    : extraType === 'wide'
      ? ['stumped', 'run_out', 'obstructing_field']
      : ['bowled', 'caught', 'lbw', 'stumped', 'run_out', 'hit_wicket'];
  return candidates[Math.floor(Math.random() * candidates.length)];
}

function drawDelivery(freeHit) {
  const roll = Math.random();
  if (roll < 0.025) {
    const wicketType = drawWicketType(null, freeHit);
    return { runs: 0, extras: 0, runsCompleted: 0, wicket: true, wicketType, legal: true };
  }
  if (roll < 0.075) {
    const runsCompleted = Math.random() < 0.12 ? 1 : 0;
    const wicket = Math.random() < 0.015;
    const wicketType = wicket ? drawWicketType('wide', freeHit) : null;
    return {
      runs: 0,
      extras: 1 + runsCompleted,
      runsCompleted,
      wicket: wicket && isWicketAllowed({ wicketType, extraType: 'wide', freeHit }),
      wicketType,
      legal: false,
      extraType: 'wide'
    };
  }
  if (roll < 0.095) {
    const battingRuns = Math.random() < 0.3 ? 1 : 0;
    return {
      runs: battingRuns,
      extras: 1,
      runsCompleted: battingRuns,
      wicket: false,
      legal: false,
      extraType: 'no_ball'
    };
  }
  if (roll < 0.115) {
    const runsCompleted = Math.random() < 0.75 ? 1 : 2;
    const extraType = Math.random() < 0.5 ? 'bye' : 'leg_bye';
    return { runs: 0, extras: runsCompleted, runsCompleted, wicket: false, legal: true, extraType };
  }
  const outcome = drawRuns();
  const wicket = outcome.runs === 0 && Math.random() < 0.025;
  const wicketType = wicket ? drawWicketType(null, freeHit) : null;
  return {
    ...outcome,
    extras: 0,
    wicket: wicket && isWicketAllowed({ wicketType, freeHit }),
    wicketType,
    legal: true
  };
}

function currentFreeHit(inningsBalls) {
  let pending = false;
  for (const ball of inningsBalls) {
    if (ball.extraType === 'no_ball') pending = true;
    else if (ball.legal) pending = false;
  }
  return pending;
}

function battingState(inningsBalls, battingSquad, eligibleBatters = battingSquad.batters) {
  let striker = eligibleBatters[0];
  let nonStriker = eligibleBatters[1];
  let nextBatter = 2;
  for (const ball of inningsBalls) {
    striker = ball.striker || ball.batter || striker;
    nonStriker = ball.nonStriker || nonStriker;
    const runsCompleted = ball.runsCompleted ?? ((ball.batterRuns ?? ball.runs ?? 0) % 2);
    if (runsCompleted % 2 === 1) [striker, nonStriker] = [nonStriker, striker];
    if (ball.wicket) {
      const dismissed = ball.dismissedBatter || striker;
      if (dismissed === striker) striker = eligibleBatters[nextBatter++];
      else nonStriker = eligibleBatters[nextBatter++];
    }
    if (ball.legal && ball.ball === 6) [striker, nonStriker] = [nonStriker, striker];
  }
  return { striker, nonStriker, nextBatterIndex: nextBatter };
}

async function normalizeBowlerSchedule(matchId, innings, inningsBalls, bowlers) {
  const changes = new Map();
  for (const ball of inningsBalls) {
    const expectedBowler = getBowlerForOver(bowlers, Number(ball.over));
    if (ball.bowler !== expectedBowler) changes.set(Number(ball.over), expectedBowler);
  }
  const assignments = [...changes].map(([over, bowler]) => ({ over, bowler }));
  await updateBowlerAssignments(matchId, innings, assignments);
  for (const ball of inningsBalls) {
    const expectedBowler = getBowlerForOver(bowlers, Number(ball.over));
    if (ball.bowler !== expectedBowler) {
      ball.bowler = expectedBowler;
      broadcast(matchId, { type: 'ball_correction', ball });
    }
  }
}

export async function simulateBall(matchId = 'demo') {
  const existing = await getAllBalls(matchId);
  let match = await ensureMatch({
    _id: matchId,
    title: 'India vs Australia',
    home: 'IND',
    away: 'AUS',
    status: 'LIVE',
    innings: 1,
    target: null,
    oversLimit: ODI_RULES.maxOvers,
    wicketsLimit: ODI_RULES.maxWickets,
    superOverNumber: 0,
    aiCommentaryEnabled: true,
    tossWinner: 'IND',
    tossDecision: 'bat',
    battingFirst: 'IND',
    updatedAt: new Date()
  });
  let innings = match.innings || 1;
  let oversLimit = match.oversLimit || ODI_RULES.maxOvers;
  let wicketsLimit = match.wicketsLimit || ODI_RULES.maxWickets;
  let superOverNumber = match.superOverNumber || 0;
  let inningsBalls = getInningsBalls(existing, innings, oversLimit, wicketsLimit);
  let legalCount = inningsBalls.filter(ball => ball.legal).length;
  let inningsRuns = inningsBalls.reduce((total, ball) => total + ball.runs + ball.extras, 0);
  let inningsWickets = inningsBalls.filter(ball => ball.wicket).length;
  const inningsNumber = (innings - 1) % 2 + 1;
  const inningsEnded = isInningsComplete({
    wickets: inningsWickets,
    legalBalls: legalCount,
    oversLimit,
    maxWickets: wicketsLimit,
    target: inningsNumber === 2 ? match.target : undefined,
    runs: inningsRuns
  });

  if (inningsEnded) {
    if (legalCount % 6 !== 0) {
      const finalOver = Math.floor(legalCount / 6);
      const finalOverRuns = inningsBalls
        .filter(ball => ball.over === finalOver)
        .reduce((total, ball) => total + ball.runs + ball.extras, 0);
      await scorePredictions(matchId, innings, finalOver, finalOverRuns);
    }
    let tied = false;
    if (inningsNumber === 2) {
      const firstInningsBall = existing.find(ball => ball.innings === innings - 1);
      const firstInningsLimit = firstInningsBall?.oversLimit || ODI_RULES.maxOvers;
      const firstWicketsLimit = firstInningsBall?.wicketsLimit || ODI_RULES.maxWickets;
      const firstInningsScore = getScore(existing, innings - 1, firstInningsLimit, firstWicketsLimit);
      const target = match.target || firstInningsScore.runs + 1;
      const battingTeam = getBattingTeamForInnings(match, innings);
      const fieldingTeam = getBattingTeamForInnings(match, innings - 1);
      const result = getMatchResult({
        runs: inningsRuns,
        wickets: inningsWickets,
        legalBalls: legalCount,
        oversLimit,
        maxWickets: wicketsLimit,
        minimumOvers: superOverNumber ? 0 : ODI_RULES.minimumOversForResult,
        target,
        battingTeam,
        fieldingTeam,
        isSuperOver: superOverNumber > 0
      });
      tied = result === (superOverNumber ? 'The Super Over is tied.' : 'The ODI is tied.');
      if (tied) {
        const nextNumber = superOverNumber + 1;
        const message = superOverNumber
          ? `Super Over ${superOverNumber} is tied. Super Over ${nextNumber} follows.`
          : 'The ODI is tied. A Super Over follows.';
        broadcast(matchId, { type: 'match_result', result: message });
      } else if (result) {
        broadcast(matchId, { type: 'match_result', result });
      }
    }
    const completedScore = getScore(existing, innings, oversLimit, wicketsLimit);
    const battingTeam = getBattingTeamForInnings(match, innings);
    const topScorer = getTopScorer(existing, innings, oversLimit, wicketsLimit);
    const overTotals = new Map();
    const bowlingFigures = new Map();
    for (const ball of inningsBalls) {
      overTotals.set(ball.over, (overTotals.get(ball.over) || 0) + ball.runs + ball.extras);
      if (!ball.bowler) continue;
      const figures = bowlingFigures.get(ball.bowler) || { wickets: 0, runs: 0, legalBalls: 0 };
      if (ball.legal) figures.legalBalls += 1;
      figures.runs += ball.runs + (['bye', 'leg_bye'].includes(ball.extraType) ? 0 : ball.extras);
      if (ball.wicket && ['bowled', 'caught', 'lbw', 'stumped', 'hit_wicket'].includes(ball.wicketType)) figures.wickets += 1;
      bowlingFigures.set(ball.bowler, figures);
    }
    const bestBowler = [...bowlingFigures.entries()]
      .sort((a, b) => b[1].wickets - a[1].wickets || a[1].runs - b[1].runs)[0];
    const highestOver = [...overTotals.entries()].sort((a, b) => b[1] - a[1])[0];
    const highlightCandidates = [
      { id: 'innings_score', text: `${battingTeam} finished on ${completedScore.runs}/${completedScore.wickets} in ${completedScore.overs} overs.` },
      ...(topScorer ? [{ id: 'top_batter', text: `${topScorer[0]} top-scored with ${topScorer[1]} runs.` }] : []),
      ...(bestBowler ? [{
        id: 'best_bowling',
        text: `${bestBowler[0]} took ${bestBowler[1].wickets}/${bestBowler[1].runs} in ${Math.floor(bestBowler[1].legalBalls / 6)}.${bestBowler[1].legalBalls % 6} overs.`
      }] : []),
      ...(highestOver ? [{ id: 'highest_over', text: `Over ${highestOver[0] + 1} was the highest-scoring over with ${highestOver[1]} runs.` }] : [])
    ];
    void selectInningsHighlights(highlightCandidates).then(async selectedSummary => {
      const summary = {
        ...selectedSummary,
        battingTeam,
        oversLimit,
        wicketsLimit,
        superOverNumber
      };
      await updateMatch(matchId, {
        inningsSummaries: { ...(match.inningsSummaries || {}), [innings]: summary }
      });
      broadcast(matchId, { type: 'innings_summary', innings, summary });
    }).catch(error => console.error('Innings summary persistence failed:', error));
    innings += 1;
    const startingSuperOver = tied ? superOverNumber + 1 : inningsNumber === 2 ? 0 : superOverNumber;
    const target = inningsNumber === 1 ? inningsRuns + 1 : null;
    const nextOversLimit = startingSuperOver
      ? ODI_RULES.superOverOvers
      : inningsNumber === 2 ? ODI_RULES.maxOvers : oversLimit;
    const nextWicketsLimit = startingSuperOver
      ? ODI_RULES.superOverMaxWickets
      : inningsNumber === 2 ? ODI_RULES.maxWickets : wicketsLimit;
    match = await updateMatch(matchId, {
      innings,
      target,
      oversLimit: nextOversLimit,
      wicketsLimit: nextWicketsLimit,
      superOverNumber: startingSuperOver,
      updatedAt: new Date()
    });
    oversLimit = nextOversLimit;
    wicketsLimit = nextWicketsLimit;
    superOverNumber = startingSuperOver;
    inningsBalls = [];
    legalCount = 0;
    broadcast(matchId, {
      type: 'innings_start',
      innings,
      inningsNumber: (innings - 1) % 2 + 1,
      target,
      oversLimit,
      wicketsLimit,
      superOverNumber,
      battingTeam: getBattingTeamForInnings(match, innings)
    });
  }

  const over = Math.floor(legalCount / 6);
  const ballNumber = legalCount % 6 + 1;
  const battingTeam = getBattingTeamForInnings(match, innings);
  const battingSquad = teams[battingTeam];
  const bowlingSquad = teams[battingTeam === 'IND' ? 'AUS' : 'IND'];
  let eligibleBowlers = bowlingSquad.bowlers;
  let eligibleBatters = battingSquad.batters;
  if (superOverNumber > 0) {
    const dismissedPreviously = new Set(existing
      .filter(ball => ball.superOverNumber > 0
        && ball.superOverNumber < superOverNumber
        && ball.battingTeam === battingTeam
        && ball.wicket)
      .map(ball => ball.dismissedBatter)
      .filter(Boolean));
    eligibleBatters = battingSquad.batters.filter(batter => !dismissedPreviously.has(batter));
    const previousSuperOverBowlers = new Set(existing
      .filter(ball => ball.superOverNumber === superOverNumber - 1 && ball.superOverNumber > 0)
      .map(ball => ball.bowler));
    eligibleBowlers = bowlingSquad.bowlers.filter(bowler => !previousSuperOverBowlers.has(bowler));
    if (eligibleBowlers.length === 0) throw new Error('No eligible bowler remains for this Super Over.');
  } else {
    await normalizeBowlerSchedule(matchId, innings, inningsBalls, bowlingSquad.bowlers);
  }
  const { striker, nonStriker, nextBatterIndex } = battingState(inningsBalls, battingSquad, eligibleBatters);
  const freeHit = currentFreeHit(inningsBalls);
  const outcome = drawDelivery(freeHit);
  const powerplay = getPowerplay(over, oversLimit);
  const afterRunsStriker = outcome.runsCompleted % 2 === 1 ? nonStriker : striker;
  const afterRunsNonStriker = outcome.runsCompleted % 2 === 1 ? striker : nonStriker;
  const dismissedBatter = outcome.wicket
    ? outcome.wicketType === 'run_out' && Math.random() < 0.5 ? afterRunsNonStriker : afterRunsStriker
    : null;
  let nextStriker = afterRunsStriker;
  let nextNonStriker = afterRunsNonStriker;
  if (dismissedBatter === nextStriker) nextStriker = battingSquad.batters[nextBatterIndex];
  else if (dismissedBatter === nextNonStriker) nextNonStriker = battingSquad.batters[nextBatterIndex];
  if (outcome.legal && ballNumber === 6) [nextStriker, nextNonStriker] = [nextNonStriker, nextStriker];
  const bowler = getBowlerForOver(eligibleBowlers, over);
  const ball = {
    seq: await getNextSequence(matchId),
    innings,
    over,
    oversLimit,
    wicketsLimit,
    superOverNumber,
    battingTeam,
    ball: ballNumber,
    runs: outcome.runs,
    extras: outcome.extras,
    wicket: outcome.wicket,
    legal: outcome.legal,
    extraType: outcome.extraType,
    wicketType: outcome.wicket ? outcome.wicketType : null,
    dismissedBatter,
    batter: striker,
    batterRuns: outcome.runs,
    striker,
    nonStriker,
    nextStriker,
    nextNonStriker,
    runsCompleted: outcome.runsCompleted,
    bowler,
    freeHit,
    powerplay: powerplay.phase,
    maxOutsideCircle: powerplay.maxOutsideCircle,
    matchBall: over < ODI_RULES.ballSelectionOver
      ? (over % ODI_RULES.newBallsPerInnings === 0 ? 'A' : 'B')
      : 'A',
    commentary: '',
    timestamp: new Date()
  };
  ball.commentary = fallbackCommentary(ball);
  const savedBall = await saveBall(matchId, ball);
  broadcast(matchId, { type: 'ball', ...savedBall });

  if (match.aiCommentaryEnabled !== false) void generateCommentary(ball).then(async commentary => {
    if (!commentary || commentary === ball.commentary) return;
    await updateBallCommentary(matchId, ball.seq, commentary);
    broadcast(matchId, { type: 'commentary', seq: ball.seq, commentary });
  });

  const score = getScore([...existing, savedBall], innings, oversLimit, wicketsLimit);
  if (score.legalBalls > 0 && score.legalBalls % 6 === 0) {
    const completedOver = Math.floor(score.legalBalls / 6) - 1;
    const overRuns = [...existing, savedBall]
      .filter(item => item.innings === innings && item.over === completedOver)
      .reduce((total, item) => total + item.runs + item.extras, 0);
    await scorePredictions(matchId, innings, completedOver, overRuns);
    broadcast(matchId, { type: 'over_complete', innings, over: completedOver, runs: overRuns });
  }
  await updateMatch(matchId, { updatedAt: new Date() });
  return savedBall;
}

export function startSimulator() {
  let simulationRunning = false;
  const timer = setInterval(() => {
    if (simulationRunning) return;
    simulationRunning = true;
    void simulateBall()
      .catch(error => console.error('Demo simulator failed:', error))
      .finally(() => { simulationRunning = false; });
  }, Number(process.env.BALL_INTERVAL_MS) || 2200);
  timer.unref();
}

export function getBatterNames(team = 'IND') {
  return teams[team]?.batters || teams.IND.batters;
}
