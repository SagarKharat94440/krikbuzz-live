import { ODI_RULES } from './cricket-rules.js';

export function getInningsBalls(
  balls,
  innings = 1,
  oversLimit = ODI_RULES.maxOvers,
  maxWickets = ODI_RULES.maxWickets
) {
  const ordered = balls
    .filter(ball => ball.innings === innings)
    .sort((a, b) => (a.seq ?? 0) - (b.seq ?? 0));
  const accepted = [];
  let wickets = 0;
  let legalBalls = 0;
  for (const ball of ordered) {
    if (wickets >= maxWickets || legalBalls >= oversLimit * 6) break;
    accepted.push(ball);
    if (ball.wicket) wickets += 1;
    if (ball.legal) legalBalls += 1;
  }
  return accepted;
}

export function getScore(
  balls,
  innings = 1,
  oversLimit = ODI_RULES.maxOvers,
  maxWickets = ODI_RULES.maxWickets
) {
  const inningsBalls = getInningsBalls(balls, innings, oversLimit, maxWickets);
  const legalBalls = inningsBalls.filter(ball => ball.legal);
  const runs = inningsBalls.reduce((total, ball) => total + (ball.runs || 0) + (ball.extras || 0), 0);
  const wickets = inningsBalls.filter(ball => ball.wicket).length;
  const legalCount = legalBalls.length;
  const completedOvers = Math.floor(legalCount / 6);
  const ballsInOver = legalCount % 6;
  const overs = `${completedOvers}.${ballsInOver}`;
  const runRate = legalCount ? Number((runs / (legalCount / 6)).toFixed(2)) : 0;
  return { runs, wickets, overs, runRate, legalBalls: legalCount };
}

export function scoreForBucket(predictedBucket, actualRuns) {
  const buckets = ['0-5', '6-10', '11+'];
  const actualIndex = actualRuns <= 5 ? 0 : actualRuns <= 10 ? 1 : 2;
  const predictedIndex = buckets.indexOf(predictedBucket);
  if (predictedIndex < 0) return 0;
  return predictedIndex === actualIndex ? 10 : Math.abs(predictedIndex - actualIndex) === 1 ? 3 : 0;
}

export function getTopScorer(
  balls,
  innings = 1,
  oversLimit = ODI_RULES.maxOvers,
  maxWickets = ODI_RULES.maxWickets
) {
  const totals = new Map();
  for (const ball of getInningsBalls(balls, innings, oversLimit, maxWickets)) {
    if (!ball.batter) continue;
    totals.set(ball.batter, (totals.get(ball.batter) ?? 0) + (ball.batterRuns ?? ball.runs ?? 0));
  }
  return [...totals.entries()].sort((a, b) => b[1] - a[1])[0] ?? null;
}
