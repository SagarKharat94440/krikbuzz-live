export const ODI_RULES = Object.freeze({
  maxOvers: 50,
  maxWickets: 10,
  maxBowlerOvers: 10,
  superOverOvers: 1,
  superOverMaxWickets: 2,
  minimumOversForResult: 20,
  newBallsPerInnings: 2,
  ballSelectionOver: 34
});

const noBallDismissals = new Set(['run_out', 'hit_ball_twice', 'obstructing_field']);
const wideDismissals = new Set(['stumped', 'run_out', 'hit_ball_twice', 'obstructing_field', 'hit_wicket']);

export function getPowerplay(over, oversLimit = ODI_RULES.maxOvers) {
  const firstPhaseOvers = Math.ceil(oversLimit * 0.2);
  const thirdPhaseOvers = Math.floor(oversLimit * 0.2);
  const secondPhaseEnd = oversLimit - thirdPhaseOvers - 1;
  const phases = [
    { startOver: 0, endOver: firstPhaseOvers - 1, phase: 1, maxOutsideCircle: 2 },
    { startOver: firstPhaseOvers, endOver: secondPhaseEnd, phase: 2, maxOutsideCircle: 4 },
    { startOver: secondPhaseEnd + 1, endOver: oversLimit - 1, phase: 3, maxOutsideCircle: 5 }
  ];
  return phases.find(phase => over >= phase.startOver && over <= phase.endOver) || null;
}

export function getMaximumBowlerOvers(oversLimit = ODI_RULES.maxOvers) {
  return Math.min(ODI_RULES.maxBowlerOvers, Math.ceil(oversLimit / 5));
}

export function getBowlerForOver(bowlers, over) {
  if (!Array.isArray(bowlers) || bowlers.length === 0 || !Number.isInteger(over) || over < 0) {
    throw new RangeError('A valid bowler list and non-negative over are required.');
  }
  return bowlers[over % bowlers.length];
}

export function getBattingTeamForInnings(match, innings) {
  const battingFirst = match.battingFirst || 'IND';
  const otherTeam = battingFirst === 'IND' ? 'AUS' : 'IND';
  const superOverNumber = match.superOverNumber || 0;
  if (superOverNumber > 0) {
    const firstInSuperOver = superOverNumber % 2 === 1 ? otherTeam : battingFirst;
    return innings % 2 === 1
      ? firstInSuperOver
      : firstInSuperOver === 'IND' ? 'AUS' : 'IND';
  }
  return innings % 2 === 1 ? battingFirst : otherTeam;
}

export function isWicketAllowed({ wicketType, extraType, freeHit = false }) {
  if (!wicketType) return true;
  if (freeHit) return noBallDismissals.has(wicketType);
  if (extraType === 'no_ball') return noBallDismissals.has(wicketType);
  if (extraType === 'wide') return wideDismissals.has(wicketType);
  return true;
}

export function isInningsComplete({
  wickets,
  legalBalls,
  oversLimit = ODI_RULES.maxOvers,
  maxWickets = ODI_RULES.maxWickets,
  target,
  runs
}) {
  return wickets >= maxWickets
    || legalBalls >= oversLimit * 6
    || (Number.isInteger(target) && runs >= target);
}

export function getMatchResult({
  runs,
  wickets,
  legalBalls,
  oversLimit,
  maxWickets = ODI_RULES.maxWickets,
  minimumOvers = ODI_RULES.minimumOversForResult,
  target,
  battingTeam,
  fieldingTeam,
  isSuperOver = false
}) {
  if (runs >= target) {
    const remainingWickets = Math.max(0, maxWickets - wickets);
    const margin = `${remainingWickets} wicket${remainingWickets === 1 ? '' : 's'}`;
    return isSuperOver
      ? `${battingTeam} won the Super Over by ${margin}.`
      : `${battingTeam} won by ${margin}.`;
  }
  if (runs === target - 1 && (wickets >= maxWickets || legalBalls >= oversLimit * 6)) {
    return isSuperOver ? 'The Super Over is tied.' : 'The ODI is tied.';
  }
  if (wickets >= maxWickets) {
    const margin = `${target - runs - 1} runs`;
    return isSuperOver
      ? `${fieldingTeam} won the Super Over by ${margin}.`
      : `${fieldingTeam} won by ${margin}.`;
  }
  if (legalBalls < oversLimit * 6) return null;
  if (legalBalls < minimumOvers * 6) return 'No result: the second innings did not reach the 20-over minimum.';
  const margin = `${target - runs - 1} runs`;
  return isSuperOver
    ? `${fieldingTeam} won the Super Over by ${margin}.`
    : `${fieldingTeam} won by ${margin}.`;
}

