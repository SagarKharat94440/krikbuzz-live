import { useCallback, useEffect, useMemo, useRef, useState } from 'react';

const API_BASE = import.meta.env.VITE_API_URL || '';
const MATCH_ID = 'demo';
const OFFLINE_CACHE_KEY = 'krikbuzz-offline-scorecard';
const storedUser = () => {
  try {
    return JSON.parse(localStorage.getItem('krikbuzz-user') || 'null');
  } catch {
    return null;
  }
};

function getOfflineSnapshot() {
  try {
    const snapshot = JSON.parse(localStorage.getItem(OFFLINE_CACHE_KEY) || 'null');
    if (!snapshot || !Array.isArray(snapshot.balls)) return null;
    return snapshot;
  } catch {
    return null;
  }
}

function persistOfflineSnapshot(match, balls) {
  if (!match || !balls.length) return;
  try {
    localStorage.setItem(OFFLINE_CACHE_KEY, JSON.stringify({
      match,
      balls: balls.slice(-1200),
      savedAt: new Date().toISOString()
    }));
  } catch (error) {
    console.warn('Unable to save an offline scorecard:', error);
  }
}

async function request(path, options = {}, token) {
  const response = await fetch(`${API_BASE}${path}`, {
    ...options,
    headers: {
      'Content-Type': 'application/json',
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...options.headers
    }
  });
  const body = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(body.error || 'Something went wrong. Please try again.');
  return body;
}

function initials(name = '') {
  return name.split(/\s+/).slice(0, 2).map(part => part[0]).join('').toUpperCase() || 'F';
}

function getValidInningsBalls(balls, innings, oversLimit = 50, maxWickets = 10) {
  const accepted = [];
  let wickets = 0;
  let legalBalls = 0;
  for (const ball of balls) {
    if (ball.innings !== innings) continue;
    if (wickets >= maxWickets || legalBalls >= oversLimit * 6) break;
    accepted.push(ball);
    if (ball.wicket) wickets += 1;
    if (ball.legal) legalBalls += 1;
  }
  return accepted;
}

function buildScorecard(inningsBalls) {
  const batting = new Map();
  const bowling = new Map();
  for (const ball of inningsBalls) {
    if (ball.batter) {
      const batter = batting.get(ball.batter) || { name: ball.batter, runs: 0, balls: 0, fours: 0, sixes: 0, out: false, dismissalBowler: '' };
      batter.runs += ball.batterRuns ?? ball.runs ?? 0;
      if (ball.legal || ball.extraType === 'no_ball') batter.balls += 1;
      if ((ball.batterRuns ?? ball.runs) === 4) batter.fours += 1;
      if ((ball.batterRuns ?? ball.runs) === 6) batter.sixes += 1;
      if (ball.wicket) {
        batter.out = true;
        batter.dismissalBowler = ball.bowler || 'bowler';
      }
      batting.set(ball.batter, batter);
    }
    if (ball.bowler) {
      const bowler = bowling.get(ball.bowler) || { name: ball.bowler, legalBalls: 0, runs: 0, wickets: 0 };
      if (ball.legal) bowler.legalBalls += 1;
      bowler.runs += (ball.runs || 0) + (['bye', 'leg_bye'].includes(ball.extraType) ? 0 : (ball.extras || 0));
      if (ball.wicket && ['bowled', 'caught', 'lbw', 'stumped', 'hit_wicket'].includes(ball.wicketType)) bowler.wickets += 1;
      bowling.set(ball.bowler, bowler);
    }
  }
  return {
    batting: [...batting.values()].map(player => ({
      ...player,
      strikeRate: player.balls ? (player.runs / player.balls * 100).toFixed(1) : '0.0'
    })),
    bowling: [...bowling.values()].map(player => ({
      ...player,
      overs: `${Math.floor(player.legalBalls / 6)}.${player.legalBalls % 6}`,
      economy: player.legalBalls ? (player.runs / (player.legalBalls / 6)).toFixed(2) : '0.00'
    }))
  };
}

function ScorecardCard({ scorecard, score, titleId, label, teamName }) {
  return (
    <section className="scorecard-card" aria-labelledby={titleId}>
      <div className="scorecard-heading">
        <div><span className="eyebrow">{label}</span><h2 id={titleId}>Scorecard{teamName ? ` · ${teamName}` : ''}</h2></div>
        <span className="scorecard-total">{score.runs}<small>/{score.wickets}</small><span> · {score.overs} ov</span></span>
      </div>
      {!scorecard.batting.length && <p className="scorecard-empty">Player scores will appear after the first delivery.</p>}
      {scorecard.batting.length > 0 && <div className="scorecard-table-wrap">
        <table className="scorecard-table">
          <caption>Batting scorecard</caption>
          <thead><tr><th scope="col">Batter</th><th scope="col">R</th><th scope="col">B</th><th scope="col">4s</th><th scope="col">6s</th><th scope="col">SR</th></tr></thead>
          <tbody>{scorecard.batting.map(player => <tr key={player.name}>
            <th scope="row"><span className="scorecard-player">{player.name}{player.name === score.striker && !player.out ? '*' : ''}</span><small>{player.out ? `out b ${player.dismissalBowler}` : player.name === score.striker ? 'batting' : 'not out'}</small></th>
            <td className="scorecard-emphasis">{player.runs}</td><td>{player.balls}</td><td>{player.fours}</td><td>{player.sixes}</td><td>{player.strikeRate}</td>
          </tr>)}</tbody>
        </table>
      </div>}
      {scorecard.bowling.length > 0 && <div className="scorecard-table-wrap bowling-table-wrap">
        <table className="scorecard-table">
          <caption>Bowling figures</caption>
          <thead><tr><th scope="col">Bowler</th><th scope="col">O</th><th scope="col">R</th><th scope="col">W</th><th scope="col">Econ</th></tr></thead>
          <tbody>{scorecard.bowling.map(player => <tr key={player.name}>
            <th scope="row"><span className="scorecard-player">{player.name}</span></th>
            <td>{player.overs}</td><td>{player.runs}</td><td className="scorecard-emphasis">{player.wickets}</td><td>{player.economy}</td>
          </tr>)}</tbody>
        </table>
      </div>}
    </section>
  );
}

function LivePlayersCard({ batters, bowlers, score }) {
  return (
    <section className="scorecard-card live-players-card" aria-label="Current batters and recent bowlers">
      <div className="scorecard-heading">
        <div><span className="eyebrow">AT THE CREASE</span><h2>Live players</h2></div>
        <span className="scorecard-total">{score.runs}<small>/{score.wickets}</small><span> · {score.overs} ov</span></span>
      </div>
      <div className="live-player-columns">
        <section className="live-player-panel" aria-label="Current batters">
          <h3>Current batters</h3>
          {batters.length ? <div className="live-player-table-wrap">
            <table className="scorecard-table live-batting-table">
              <thead><tr><th scope="col">Batter</th><th scope="col">R</th><th scope="col">B</th><th scope="col">4s</th><th scope="col">6s</th><th scope="col">SR</th></tr></thead>
              <tbody>{batters.map(player => <tr key={player.name}>
                <th scope="row"><span className="scorecard-player">{player.name}{player.role === 'STRIKER' ? '*' : ''}</span><small>{player.role}</small></th>
                <td className="scorecard-emphasis">{player.runs}</td><td>{player.balls}</td><td>{player.fours}</td><td>{player.sixes}</td><td>{player.strikeRate}</td>
              </tr>)}</tbody>
            </table>
          </div> : <p className="scorecard-empty">The batting pair will appear after the first delivery.</p>}
        </section>
        <section className="live-player-panel" aria-label="Recent bowlers">
          <h3>Recent bowlers</h3>
          {bowlers.length ? <div className="live-player-table-wrap">
            <table className="scorecard-table live-bowling-table">
              <thead><tr><th scope="col">Bowler</th><th scope="col">O</th><th scope="col">R</th><th scope="col">W</th><th scope="col">Econ</th></tr></thead>
              <tbody>{bowlers.map(player => <tr key={player.name}>
                <th scope="row"><span className="scorecard-player">{player.name}</span></th>
                <td>{player.overs}</td><td>{player.runs}</td><td className="scorecard-emphasis">{player.wickets}</td><td>{player.economy}</td>
              </tr>)}</tbody>
            </table>
          </div> : <p className="scorecard-empty">Bowling figures will appear after the first delivery.</p>}
        </section>
      </div>
    </section>
  );
}

function App() {
  const [balls, setBalls] = useState([]);
  const [chat, setChat] = useState([]);
  const [leaderboard, setLeaderboard] = useState([]);
  const [match, setMatch] = useState(null);
  const [matchResult, setMatchResult] = useState(null);
  const [scorecardInnings, setScorecardInnings] = useState(1);
  const [user, setUser] = useState(storedUser);
  const [token, setToken] = useState(localStorage.getItem('krikbuzz-token') || '');
  const [loading, setLoading] = useState(true);
  const [feedError, setFeedError] = useState('');
  const [isOnline, setIsOnline] = useState(navigator.onLine);
  const [activeTab, setActiveTab] = useState('home');
  const [mobileNavOpen, setMobileNavOpen] = useState(false);
  const [chatText, setChatText] = useState('');
  const [question, setQuestion] = useState('');
  const [answer, setAnswer] = useState('');
  const [authOpen, setAuthOpen] = useState(false);
  const [authMode, setAuthMode] = useState('login');
  const [authError, setAuthError] = useState('');
  const [actionError, setActionError] = useState('');
  const [authBusy, setAuthBusy] = useState(false);
  const [chatBusy, setChatBusy] = useState(false);
  const [askBusy, setAskBusy] = useState(false);
  const [predictionBusy, setPredictionBusy] = useState(false);
  const [prediction, setPrediction] = useState('');
  const [predictionStatus, setPredictionStatus] = useState('');
  const [aiCommentaryEnabled, setAiCommentaryEnabled] = useState(true);
  const [aiCommentaryBusy, setAiCommentaryBusy] = useState(false);
  const chatEndRef = useRef(null);
  const latestSeq = balls.at(-1)?.seq || 0;
  const latestSeqRef = useRef(0);
  latestSeqRef.current = latestSeq;

  const syncLeaderboard = useCallback(async () => {
    try {
      const data = await request(`/api/matches/${MATCH_ID}/leaderboard`);
      setLeaderboard(data.leaderboard || []);
    } catch (error) {
      setActionError(error.message);
    }
  }, []);

  useEffect(() => {
    let active = true;
    async function load() {
      const cached = getOfflineSnapshot();
      const results = await Promise.allSettled([
          request(`/api/matches/${MATCH_ID}/balls?since=0`),
          request(`/api/matches/${MATCH_ID}/chat`),
          request('/api/matches'),
          request(`/api/matches/${MATCH_ID}/leaderboard`)
      ]);
      if (!active) return;
      const [ballResult, chatResult, matchResult, boardResult] = results;
      const freshBalls = ballResult.status === 'fulfilled' ? ballResult.value.balls || [] : cached?.balls || [];
      const freshMatch = matchResult.status === 'fulfilled'
        ? matchResult.value.matches?.find(item => item._id === MATCH_ID) || null
        : cached?.match || null;
      setBalls(freshBalls);
      setChat(chatResult.status === 'fulfilled' ? chatResult.value.messages || [] : []);
      setMatch(freshMatch);
      setAiCommentaryEnabled(freshMatch?.aiCommentaryEnabled !== false);
      setLeaderboard(boardResult.status === 'fulfilled' ? boardResult.value.leaderboard || [] : []);
      if (ballResult.status === 'rejected' || matchResult.status === 'rejected') {
        setFeedError(cached
          ? 'Offline mode: showing the last saved scorecard and delivery history.'
          : 'Unable to load match data. Check your connection and try again.');
      } else {
        setFeedError('');
      }
      setLoading(false);
    }
    void load();
    return () => { active = false; };
  }, []);

  useEffect(() => {
    const handleOnline = () => setIsOnline(true);
    const handleOffline = () => {
      setIsOnline(false);
      setFeedError('Offline mode: showing the last saved scorecard and delivery history.');
    };
    window.addEventListener('online', handleOnline);
    window.addEventListener('offline', handleOffline);
    return () => {
      window.removeEventListener('online', handleOnline);
      window.removeEventListener('offline', handleOffline);
    };
  }, []);

  useEffect(() => {
    if (!loading) persistOfflineSnapshot(match, balls);
  }, [balls, loading, match]);

  useEffect(() => {
    if (loading) return undefined;
    let socket;
    let reconnectTimer;
    let retry = 0;
    let disposed = false;
    const protocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
    const host = import.meta.env.VITE_WS_URL || `${protocol}//${window.location.host}`;
    function connect() {
      if (disposed) return;
      socket = new WebSocket(`${host}/ws?matchId=${MATCH_ID}&since=${latestSeqRef.current}`);
      socket.onopen = () => {
        retry = 0;
        setIsOnline(true);
        setFeedError('');
      };
      socket.onmessage = event => {
        try {
          const message = JSON.parse(event.data);
          if (message.type === 'ball') {
            setBalls(previous => {
              if (previous.some(item => item.seq === message.seq)) return previous;
              return [...previous, message].sort((a, b) => a.seq - b.seq);
            });
          } else if (message.type === 'commentary') {
            setBalls(previous => previous.map(ball => ball.seq === message.seq ? { ...ball, commentary: message.commentary } : ball));
          } else if (message.type === 'ball_correction') {
            setBalls(previous => previous.map(ball => ball.seq === message.ball.seq ? message.ball : ball));
          } else if (message.type === 'chat') {
            setChat(previous => previous.some(item => item._id && item._id === message.message._id) ? previous : [...previous, message.message].slice(-50));
          } else if (message.type === 'over_complete') {
            void syncLeaderboard();
          } else if (message.type === 'innings_start') {
            setMatch(previous => previous
              ? {
                ...previous,
                innings: message.innings,
                target: message.target,
                oversLimit: message.oversLimit,
                wicketsLimit: message.wicketsLimit,
                superOverNumber: message.superOverNumber
              }
              : previous);
          } else if (message.type === 'rules_event' && message.event.type === 'dls_revision') {
            setMatch(previous => previous
              ? { ...previous, target: message.event.details.target ?? previous.target, oversLimit: message.event.details.oversLimit }
              : previous);
          } else if (message.type === 'match_result') {
            setMatchResult({ id: Date.now(), text: message.result });
          } else if (message.type === 'ai_commentary_setting') {
            setAiCommentaryEnabled(message.enabled);
            setMatch(previous => previous ? { ...previous, aiCommentaryEnabled: message.enabled } : previous);
          } else if (message.type === 'innings_summary') {
            setMatch(previous => previous ? {
              ...previous,
              inningsSummaries: { ...previous.inningsSummaries, [message.innings]: message.summary }
            } : previous);
          }
        } catch {
          setFeedError('Received an unreadable live update. Reconnecting…');
        }
      };
      socket.onclose = () => {
        if (disposed) return;
        if (!navigator.onLine) {
          setIsOnline(false);
          setFeedError('Offline mode: showing the last saved scorecard and delivery history.');
        } else {
          setFeedError('Live connection interrupted. Reconnecting automatically…');
        }
        retry += 1;
        reconnectTimer = window.setTimeout(connect, Math.min(1000 * (2 ** Math.min(retry, 4)), 12000));
      };
      socket.onerror = () => socket.close();
    }
    connect();
    return () => {
      disposed = true;
      window.clearTimeout(reconnectTimer);
      socket?.close();
    };
  }, [loading, syncLeaderboard]);

  useEffect(() => {
    chatEndRef.current?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
  }, [chat]);

  useEffect(() => {
    if (!matchResult) return undefined;
    const timeout = window.setTimeout(() => setMatchResult(null), 12000);
    return () => window.clearTimeout(timeout);
  }, [matchResult]);

  const innings = match?.innings || 1;
  const firstInnings = innings % 2 === 0 ? innings - 1 : innings;
  const battingFirst = match?.battingFirst || 'IND';
  const otherTeam = battingFirst === 'IND' ? 'AUS' : 'IND';
  const activeSuperOver = match?.superOverNumber || 0;
  const firstTeamOfPair = activeSuperOver
    ? activeSuperOver % 2 === 1 ? otherTeam : battingFirst
    : battingFirst;
  const secondTeamOfPair = firstTeamOfPair === 'IND' ? 'AUS' : 'IND';
  const inningsLabel = (inningsId, summary) => {
    const superOverNumber = summary?.superOverNumber
      || (inningsId === firstInnings || inningsId === firstInnings + 1 ? activeSuperOver : 0);
    return superOverNumber
      ? `SUPER OVER ${superOverNumber} · INNINGS ${inningsId % 2 === 1 ? '1' : '2'}`
      : inningsId === firstInnings ? '1ST INNINGS' : '2ND INNINGS';
  };
  const inningsTeamName = (inningsId, summary) => summary?.battingTeam
    || (inningsId === firstInnings ? firstTeamOfPair : secondTeamOfPair);
  const sideInningsLabel = (inningsId, hasBatted) => {
    if (!hasBatted) return 'YET TO BAT';
    return activeSuperOver
      ? `SUPER OVER ${activeSuperOver} · INNINGS ${inningsId % 2 === 1 ? '1' : '2'}`
      : inningsId === firstInnings ? '1ST INNINGS' : '2ND INNINGS';
  };

  useEffect(() => {
    setScorecardInnings(innings);
  }, [innings]);

  const score = useMemo(() => {
    const inningsBalls = getValidInningsBalls(
      balls,
      innings,
      match?.oversLimit || 50,
      match?.wicketsLimit || 10
    );
    const legal = inningsBalls.filter(ball => ball.legal);
    const runs = inningsBalls.reduce((total, ball) => total + (ball.runs || 0) + (ball.extras || 0), 0);
    const wickets = inningsBalls.filter(ball => ball.wicket).length;
    const overs = `${Math.floor(legal.length / 6)}.${legal.length % 6}`;
    const runRate = legal.length ? (runs / (legal.length / 6)).toFixed(2) : '0.00';
    return {
      runs, wickets, overs, runRate, legal, inningsBalls,
      striker: inningsBalls.at(-1)?.striker || inningsBalls.at(-1)?.batter
    };
  }, [balls, innings, match?.oversLimit, match?.wicketsLimit]);

  const inningsSummaries = useMemo(() => {
    const summaries = new Map();
    for (const ball of balls) {
      const summary = summaries.get(ball.innings) || {
        runs: 0,
        wickets: 0,
        legalBalls: 0,
        oversLimit: ball.oversLimit || 50,
        wicketsLimit: ball.wicketsLimit || 10,
        superOverNumber: ball.superOverNumber || 0,
        battingTeam: ball.battingTeam
      };
      summary.oversLimit = Math.min(summary.oversLimit, ball.oversLimit || summary.oversLimit);
      if (summary.wickets >= summary.wicketsLimit || summary.legalBalls >= summary.oversLimit * 6) continue;
      summary.runs += (ball.runs || 0) + (ball.extras || 0);
      if (ball.wicket) summary.wickets += 1;
      if (ball.legal) summary.legalBalls += 1;
      summaries.set(ball.innings, summary);
    }
    for (const summary of summaries.values()) {
      summary.overs = `${Math.floor(summary.legalBalls / 6)}.${summary.legalBalls % 6}`;
    }
    return summaries;
  }, [balls]);

  const scorecard = useMemo(() => buildScorecard(score.inningsBalls), [score.inningsBalls]);

  const liveBatters = useMemo(() => {
    const lastBall = score.inningsBalls.at(-1);
    if (!lastBall) return [];
    let names = [
      lastBall.nextStriker || lastBall.striker || lastBall.batter,
      lastBall.nextNonStriker || lastBall.nonStriker
    ];
    if (!lastBall.nextStriker && lastBall.wicket) names = names.filter(name => name !== lastBall.dismissedBatter);
    const stats = new Map(scorecard.batting.map(player => [player.name, player]));
    return [...new Set(names.filter(Boolean))].slice(0, 2).map((name, index) => ({
      ...(stats.get(name) || { name, runs: 0, balls: 0, fours: 0, sixes: 0, strikeRate: '0.0' }),
      role: index === 0 ? 'STRIKER' : 'NON-STRIKER'
    }));
  }, [score.inningsBalls, scorecard.batting]);

  const recentBowlers = useMemo(() => {
    const stats = new Map(scorecard.bowling.map(player => [player.name, player]));
    const names = [];
    for (const ball of [...score.inningsBalls].reverse()) {
      if (ball.bowler && !names.includes(ball.bowler)) names.push(ball.bowler);
      if (names.length === 2) break;
    }
    return names.map(name => stats.get(name)).filter(Boolean);
  }, [score.inningsBalls, scorecard.bowling]);

  const inningsScorecards = useMemo(() => new Map([firstInnings, firstInnings + 1].map(inningsId => {
    const summary = inningsSummaries.get(inningsId);
    const oversLimit = summary?.oversLimit || (inningsId === innings ? match?.oversLimit : 50) || 50;
    const wicketsLimit = summary?.wicketsLimit || (inningsId === innings ? match?.wicketsLimit : 10) || 10;
    const inningsBalls = getValidInningsBalls(balls, inningsId, oversLimit, wicketsLimit);
    const legal = inningsBalls.filter(ball => ball.legal);
    const runs = inningsBalls.reduce((total, ball) => total + (ball.runs || 0) + (ball.extras || 0), 0);
    const wickets = inningsBalls.filter(ball => ball.wicket).length;
    const inningScore = {
      runs,
      wickets,
      overs: `${Math.floor(legal.length / 6)}.${legal.length % 6}`,
      runRate: legal.length ? (runs / (legal.length / 6)).toFixed(2) : '0.00',
      legal,
      inningsBalls,
      striker: inningsBalls.at(-1)?.striker || inningsBalls.at(-1)?.batter
    };
    return [inningsId, {
      score: inningScore,
      scorecard: buildScorecard(inningsBalls),
      teamName: inningsTeamName(inningsId, summary),
      label: inningsLabel(inningsId, summary)
    }];
  })), [
    balls,
    firstInnings,
    innings,
    inningsSummaries,
    match?.battingFirst,
    match?.oversLimit,
    match?.superOverNumber,
    match?.wicketsLimit
  ]);

  const selectedInningsScorecard = inningsScorecards.get(scorecardInnings)
    || { score: { runs: 0, wickets: 0, overs: '0.0' }, scorecard: { batting: [], bowling: [] } };

  const overRuns = useMemo(() => {
    const groups = new Map();
    for (const ball of score.inningsBalls) {
      const key = ball.over;
      if (!groups.has(key)) groups.set(key, { over: key, runs: 0, deliveries: [] });
      const group = groups.get(key);
      group.runs += (ball.runs || 0) + (ball.extras || 0);
      group.deliveries.push(ball);
    }
    return [...groups.values()].sort((a, b) => b.over - a.over).slice(0, 5);
  }, [score.inningsBalls]);

  const currentOver = Math.floor(score.legal.length / 6);
  const targetOver = score.inningsBalls.some(ball => ball.over === currentOver) ? currentOver + 1 : currentOver;
  const currentBall = balls.at(-1);
  const thisUser = leaderboard.find(entry => entry._id === user?.id);
  const inningsNumber = (innings - 1) % 2 + 1;
  const homeInnings = firstTeamOfPair === 'IND' ? firstInnings : firstInnings + 1;
  const awayInnings = firstTeamOfPair === 'AUS' ? firstInnings : firstInnings + 1;
  const homeInningsScore = inningsSummaries.get(homeInnings) || { runs: 0, wickets: 0, overs: '0.0' };
  const awayInningsScore = inningsSummaries.get(awayInnings) || { runs: 0, wickets: 0, overs: '0.0' };
  const homeHasBatted = inningsSummaries.has(homeInnings);
  const awayHasBatted = inningsSummaries.has(awayInnings);
  const battingTeam = innings % 2 === 1 ? firstTeamOfPair : secondTeamOfPair;
  const topScorer = [...scorecard.batting].sort((a, b) => b.runs - a.runs)[0];
  const boundaryLeader = [...scorecard.batting]
    .sort((a, b) => b.fours + b.sixes - a.fours - a.sixes || b.runs - a.runs)[0];

  async function submitAuth(event) {
    event.preventDefault();
    setAuthBusy(true);
    setAuthError('');
    const data = new FormData(event.currentTarget);
    const payload = {
      email: data.get('email'),
      password: data.get('password'),
      ...(authMode === 'signup' ? { name: data.get('name') } : {})
    };
    try {
      const result = await request(`/api/auth/${authMode === 'signup' ? 'signup' : 'login'}`, {
        method: 'POST',
        body: JSON.stringify(payload)
      });
      localStorage.setItem('krikbuzz-token', result.token);
      localStorage.setItem('krikbuzz-user', JSON.stringify(result.user));
      setToken(result.token);
      setUser(result.user);
      setAuthOpen(false);
    } catch (error) {
      setAuthError(error.message);
    } finally {
      setAuthBusy(false);
    }
  }

  function navigateTo(tab) {
    setActiveTab(tab);
    setMobileNavOpen(false);
  }

  function signOut() {
    localStorage.removeItem('krikbuzz-token');
    localStorage.removeItem('krikbuzz-user');
    setToken('');
    setUser(null);
  }

  async function submitChat(event) {
    event.preventDefault();
    if (!token) { setAuthOpen(true); return; }
    if (!chatText.trim()) return;
    setChatBusy(true);
    setActionError('');
    try {
      const data = await request(`/api/matches/${MATCH_ID}/chat`, {
        method: 'POST',
        body: JSON.stringify({ text: chatText.trim() })
      }, token);
      setChat(previous => previous.some(item => item._id && item._id === data.message._id) ? previous : [...previous, data.message].slice(-50));
      setChatText('');
    } catch (error) {
      setActionError(error.message);
    } finally {
      setChatBusy(false);
    }
  }

  async function submitPrediction(event) {
    event.preventDefault();
    if (!token) { setAuthOpen(true); return; }
    if (!prediction) return;
    setPredictionBusy(true);
    setActionError('');
    setPredictionStatus('');
    try {
      await request(`/api/matches/${MATCH_ID}/predictions`, {
        method: 'POST',
        body: JSON.stringify({ innings: match?.innings || 1, over: targetOver, bucket: prediction })
      }, token);
      setPredictionStatus(`Locked in for over ${targetOver + 1}. Good luck!`);
      setPrediction('');
      await syncLeaderboard();
    } catch (error) {
      setActionError(error.message);
    } finally {
      setPredictionBusy(false);
    }
  }

  async function submitQuestion(event) {
    event.preventDefault();
    if (!question.trim()) return;
    setAskBusy(true);
    setAnswer('');
    setActionError('');
    try {
      const data = await request(`/api/matches/${MATCH_ID}/ask`, {
        method: 'POST',
        body: JSON.stringify({ question: question.trim() })
      });
      setAnswer(data.answer);
    } catch (error) {
      setActionError(error.message);
    } finally {
      setAskBusy(false);
    }
  }

  async function toggleAiCommentary() {
    if (!token || user?.role !== 'admin') return;
    const enabled = !aiCommentaryEnabled;
    setAiCommentaryBusy(true);
    setActionError('');
    try {
      await request(`/api/matches/${MATCH_ID}/ai-commentary`, {
        method: 'PATCH',
        body: JSON.stringify({ enabled })
      }, token);
      setAiCommentaryEnabled(enabled);
      setMatch(previous => previous ? { ...previous, aiCommentaryEnabled: enabled } : previous);
    } catch (error) {
      setActionError(error.message);
    } finally {
      setAiCommentaryBusy(false);
    }
  }

  if (loading) {
    return <main className="loading-screen" aria-live="polite"><span className="loading-ball" />Loading the live centre…</main>;
  }

  return (
    <div className="app-shell">
      <header className="topbar">
        <a className="brand" href="#home" aria-label="Krikbuzz Live home" onClick={() => navigateTo('home')}>
          <span className="brand-mark">K</span><span>krikbuzz<span className="brand-light">live</span></span>
        </a>
        <button
          className="mobile-menu-button"
          type="button"
          aria-label={mobileNavOpen ? 'Close navigation menu' : 'Open navigation menu'}
          aria-expanded={mobileNavOpen}
          aria-controls="main-navigation"
          onClick={() => setMobileNavOpen(open => !open)}
        >
          <span /><span /><span />
        </button>
        <nav id="main-navigation" className={`top-nav ${mobileNavOpen ? 'nav-open' : ''}`} aria-label="Main navigation">
          <a className={activeTab === 'home' ? 'nav-active' : ''} aria-current={activeTab === 'home' ? 'page' : undefined} href="#home" onClick={() => navigateTo('home')}>Home</a>
          <a className={activeTab === 'live' ? 'nav-active' : ''} aria-current={activeTab === 'live' ? 'page' : undefined} href="#match" onClick={() => navigateTo('live')}>Live</a>
          <a className={activeTab === 'scorecard' ? 'nav-active' : ''} aria-current={activeTab === 'scorecard' ? 'page' : undefined} href="#scorecard" onClick={() => { navigateTo('scorecard'); setScorecardInnings(innings); }}>Scorecard</a>
          <a className={activeTab === 'predictions' ? 'nav-active' : ''} aria-current={activeTab === 'predictions' ? 'page' : undefined} href="#predictions" onClick={() => navigateTo('predictions')}>Fan zone</a>
          <a className={activeTab === 'ask' ? 'nav-active' : ''} aria-current={activeTab === 'ask' ? 'page' : undefined} href="#ask-match" onClick={() => navigateTo('ask')}>Ask AI</a>
          <a className={activeTab === 'chat' ? 'nav-active' : ''} aria-current={activeTab === 'chat' ? 'page' : undefined} href="#fan-chat" onClick={() => navigateTo('chat')}>Chat</a>
        </nav>
        <div className="top-actions">
          <button className="icon-button search-button" aria-label="Open leaderboard" onClick={() => navigateTo('predictions')}>♜</button>
          {user ? (
            <button className="profile-button" onClick={signOut} title="Sign out">
              <span className="avatar">{initials(user.name)}</span><span className="profile-name">{user.name}</span>
            </button>
          ) : (
            <button className="login-button" onClick={() => { setAuthMode('login'); setAuthOpen(true); }}>Log in <span>↗</span></button>
          )}
        </div>
      </header>

      <main className="page-wrap">
        <div className="breadcrumbs"><span>Home</span><b>/</b><span>Cricket</span><b>/</b><strong>Live match centre</strong></div>
        {feedError && <div className={`notice ${isOnline ? 'error-notice' : 'offline-notice'}`} role="status">{feedError}{isOnline && feedError.includes('Reconnecting') ? ' Your scorecard remains available.' : ''}</div>}
        {!match && <div className="notice error-notice" role="alert">Match data is unavailable. Check that the API server is running.</div>}
        {activeTab === 'home' && (
          <section className="home-intro" id="home">
            <div className="home-intro-copy">
              <span className="home-live-label"><span className="live-dot" /> LIVE NOW · SIMULATED MATCH</span>
              <h1>Every ball,<br />the moment it's bowled.</h1>
              <p>Follow the score live, call the next over, chat with fans, and ask questions answered from the match data.</p>
              <div className="home-actions">
                <button className="primary-button" type="button" onClick={() => navigateTo('live')}>Open match centre <span>→</span></button>
                <button className="secondary-button" type="button" onClick={() => navigateTo('predictions')}>Predict the next over <span>↗</span></button>
              </div>
            </div>
            <div className="home-intro-art" aria-hidden="true"><span>LIVE</span><i /><b>01</b></div>
          </section>
        )}
        <section className={`match-hero ${activeTab !== 'home' && activeTab !== 'live' ? 'section-tab-hidden' : ''}`} id="match" aria-label="Live match scoreboard">
          <div className="hero-topline">
            <div className="series-label"><span className="live-dot" /> LIVE <span className="divider">/</span> {match?.title || 'India vs Australia'} <span className="series-muted">· ICC ODI · {match?.tossWinner || 'IND'} won toss, chose to {match?.tossDecision || 'bat'}</span></div>
            <button className="share-button" onClick={() => navigator.clipboard?.writeText(window.location.href)}>↗ <span>Share match</span></button>
          </div>
          <div className="scoreboard">
            <div className="team-score team-home">
              <div className="team-identity"><span className="flag india-flag"><i /></span><span>INDIA<small>{sideInningsLabel(homeInnings, homeHasBatted)}</small></span></div>
              <div className="score-numbers">{homeHasBatted ? <><strong>{homeInningsScore.runs}<span>/{homeInningsScore.wickets}</span></strong><small>{homeInningsScore.overs} <span>OVERS</span></small></> : <><strong className="not-started">—<span>/—</span></strong><small>Yet to bat</small></>}</div>
            </div>
            <div className="match-state">
              <span className="innings-chip">{activeSuperOver ? `SUPER OVER ${activeSuperOver} · INNINGS ${inningsNumber}` : `${inningsNumber === 1 ? '1ST' : '2ND'} INNINGS`}</span>
              <div className="vs">VS</div>
              <p>{battingTeam} batting{inningsNumber === 2 && match?.target ? ` · Target ${match.target}` : ''}</p>
            </div>
            <div className="team-score team-away">
              <div className="team-identity"><span className="flag australia-flag">✦</span><span>AUSTRALIA<small>{sideInningsLabel(awayInnings, awayHasBatted)}</small></span></div>
              <div className="score-numbers">{awayHasBatted ? <><strong>{awayInningsScore.runs}<span>/{awayInningsScore.wickets}</span></strong><small>{awayInningsScore.overs} <span>OVERS</span></small></> : <><strong className="not-started">—<span>/—</span></strong><small>Yet to bat</small></>}</div>
            </div>
          </div>
          <div className="scoreboard-commentary" aria-live="polite">
            <span>{currentBall ? `BALL ${currentBall.over + 1}.${currentBall.ball} COMMENTARY` : 'LIVE COMMENTARY'}</span>
            <p>{aiCommentaryEnabled
              ? (currentBall?.commentary || 'Commentary will appear with the first delivery.')
              : 'AI commentary is disabled. Ball-by-ball updates remain live.'}</p>
            {user?.role === 'admin' && (
              <button
                type="button"
                className={`ai-commentary-toggle ${aiCommentaryEnabled ? 'enabled' : ''}`}
                role="switch"
                aria-checked={aiCommentaryEnabled}
                aria-label={`${aiCommentaryEnabled ? 'Disable' : 'Enable'} AI commentary`}
                onClick={toggleAiCommentary}
                disabled={aiCommentaryBusy}
              >
                <span>{aiCommentaryEnabled ? 'AI ON' : 'AI OFF'}</span><i aria-hidden="true" />
              </button>
            )}
          </div>
          {matchResult && <div className="match-result-banner" role="status">{matchResult.text}</div>}
          <div className="match-footer">
            <div className="venue"><span className="pin">⌖</span> Narendra Modi Stadium, Ahmedabad</div>
            <div className="match-metrics"><span><small>RUN RATE</small><b>{score.runRate}</b></span><i /><span><small>LAST BALL</small><b>{currentBall ? (currentBall.wicket ? 'WICKET' : `${currentBall.runs + currentBall.extras} run${currentBall.runs + currentBall.extras === 1 ? '' : 's'}`) : '—'}</b></span></div>
          </div>
        </section>

        {activeTab === 'home' && (
          <section className="home-sections" aria-label="Match overview">
            <div className="home-section-heading">
              <div><span className="eyebrow">YOUR MATCHDAY</span><h2>Where to start</h2></div>
              <span className="home-section-hint">Everything happening, in one place</span>
            </div>
            <div className="home-start-grid">
              <button type="button" className="home-start-card" onClick={() => navigateTo('live')}>
                <span className="home-card-icon live-card-icon">◉</span><strong>Follow live</strong>
                <span>The score, current players, and every delivery as it happens.</span><b>Open live feed <i>→</i></b>
              </button>
              <button type="button" className="home-start-card" onClick={() => { setScorecardInnings(innings); navigateTo('scorecard'); }}>
                <span className="home-card-icon score-card-icon">▤</span><strong>Read the scorecard</strong>
                <span>Full batting and bowling figures for both innings.</span><b>View scorecard <i>→</i></b>
              </button>
              <button type="button" className="home-start-card" onClick={() => navigateTo('predictions')}>
                <span className="home-card-icon prediction-card-icon">◎</span><strong>Call the over</strong>
                <span>Predict the next over's runs and climb the fan leaderboard.</span><b>Make a prediction <i>→</i></b>
              </button>
            </div>

            <div className="home-overview-grid">
              <section className="home-content-card" aria-label="Top match performers">
                <div className="home-section-heading compact">
                  <div><span className="eyebrow">THIS MATCH</span><h2>Performers</h2></div>
                  <button type="button" className="text-button" onClick={() => { setScorecardInnings(innings); navigateTo('scorecard'); }}>Full scorecard →</button>
                </div>
                {topScorer ? (
                  <div className="performer-row">
                    <span className="performer-avatar">{initials(topScorer.name)}</span>
                    <span className="performer-copy"><small>TOP SCORER</small><strong>{topScorer.name}{topScorer.name === score.striker ? '*' : ''}</strong><span>{battingTeam} · {topScorer.balls} balls · SR {topScorer.strikeRate}</span></span>
                    <b className="performer-value">{topScorer.runs}</b>
                  </div>
                ) : <p className="home-empty">The first batter will appear here after the opening delivery.</p>}
                {boundaryLeader && boundaryLeader.name !== topScorer?.name && (
                  <div className="performer-row secondary-performer">
                    <span className="performer-avatar boundary-avatar">✦</span>
                    <span className="performer-copy"><small>MOST BOUNDARIES</small><strong>{boundaryLeader.name}</strong><span>{boundaryLeader.fours} fours · {boundaryLeader.sixes} sixes</span></span>
                    <b className="performer-value">{boundaryLeader.fours + boundaryLeader.sixes}</b>
                  </div>
                )}
              </section>

              <section className="home-content-card home-quick-leaderboard" aria-label="Leading fans">
                <div className="home-section-heading compact">
                  <div><span className="eyebrow">FAN ZONE</span><h2>Top fans</h2></div>
                  <button type="button" className="text-button" onClick={() => navigateTo('predictions')}>Leaderboard →</button>
                </div>
                {leaderboard.slice(0, 3).map((player, index) => (
                  <div className="leader-row" key={player._id}><span className={`rank rank-${index + 1}`}>{index + 1}</span><span className="leader-avatar">{initials(player.name)}</span><span className="leader-name">{player.name}</span><b className="leader-points">{player.points}<small> pts</small></b></div>
                ))}
                {!leaderboard.length && <p className="home-empty">Make the first prediction to take the top spot.</p>}
              </section>
            </div>

            <div className="home-section-heading ai-section-title">
              <div><span className="eyebrow">GROUNDED IN MATCH DATA</span><h2>On every ball, AI in this match</h2></div>
            </div>
            <div className="home-ai-grid">
              <section className="home-content-card home-commentary-card" aria-label="Latest AI commentary">
                <div className="home-ai-label"><span>✦</span> COMMENTARY ON EVERY BALL</div>
                <p>{aiCommentaryEnabled ? (currentBall?.commentary || 'Commentary will appear with the first delivery.') : 'AI commentary is switched off. Live score updates are still running.'}</p>
                <small>{currentBall ? `${currentBall.over + 1}.${currentBall.ball} · ${currentBall.bowler} to ${currentBall.batter}` : 'Waiting for the first delivery'}</small>
                <button type="button" className="text-button" onClick={() => navigateTo('live')}>All commentary →</button>
              </section>
              <section className="home-content-card home-ask-card" aria-label="Ask the match">
                <div className="home-ai-label"><span>✳</span> ASK THE MATCH</div>
                <p>Answers come from stored deliveries. If the scorecard can't answer, we'll say so.</p>
                <button type="button" className="secondary-button" onClick={() => navigateTo('ask')}>Ask a question <span>→</span></button>
                <button type="button" className="suggested-question" onClick={() => { setQuestion('Who is the top scorer?'); navigateTo('ask'); }}>Try: “Who is the top scorer?”</button>
              </section>
            </div>

            <section className="home-content-card home-innings-card" aria-label="Innings summaries">
              <div className="home-section-heading compact">
                <div><span className="eyebrow">MATCH PROGRESS</span><h2>Innings summaries</h2></div>
                <button type="button" className="text-button" onClick={() => { setScorecardInnings(innings); navigateTo('scorecard'); }}>Full scorecard →</button>
              </div>
              <div className="home-innings-list">
                {[firstInnings, firstInnings + 1].map(inningsId => {
                  const summary = inningsSummaries.get(inningsId);
                  const inningsData = inningsScorecards.get(inningsId);
                  return (
                    <button className="home-innings-row" type="button" key={inningsId} onClick={() => { setScorecardInnings(inningsId); navigateTo('scorecard'); }}>
                      <span><small>{inningsLabel(inningsId, summary)}</small><strong>{inningsData?.teamName || inningsTeamName(inningsId, summary)}</strong></span>
                      <b>{summary ? `${summary.runs}/${summary.wickets}` : 'Yet to bat'}</b>
                      <i>{summary?.overs || '—'}{summary ? ' ov' : ''}</i>
                    </button>
                  );
                })}
              </div>
            </section>
          </section>
        )}

        <nav className={`match-tabs ${activeTab === 'home' ? 'section-tab-hidden' : ''}`} aria-label="Match sections">
          {[['live', 'Live'], ['scorecard', 'Scorecard'], ['predictions', 'Fan Zone']].map(([tab, label]) => (
            <button
              key={tab}
              type="button"
              aria-current={activeTab === tab ? 'page' : undefined}
              className={activeTab === tab ? 'selected' : ''}
              onClick={() => {
                setActiveTab(tab);
                if (tab === 'scorecard') setScorecardInnings(innings);
              }}
            >{label}</button>
          ))}
        </nav>

        <div className={`content-grid ${activeTab === 'live' ? '' : 'single-panel-mode'} ${activeTab === 'home' ? 'section-tab-hidden' : ''}`}>
          <section className={`main-column ${activeTab !== 'live' ? 'section-tab-hidden mobile-hidden' : ''}`} aria-label="Live match feed">
            <div className="section-heading">
              <div><span className="eyebrow">THE ACTION</span><h1>Live from the middle<span className="green-period">.</span></h1></div>
              <div className="connection-status"><span className="live-dot" /> UPDATING LIVE</div>
            </div>

            <div className="current-over-card">
              <div className="over-head"><div><span className="eyebrow">OVER BY OVER</span><h2>Over {currentBall ? currentBall.over + 1 : 1}{currentBall?.powerplay ? <small className="powerplay-label"> · POWERPLAY {currentBall.powerplay}</small> : null}</h2></div><span className="over-total">{overRuns.find(over => over.over === currentBall?.over)?.runs ?? 0}<small> runs</small></span></div>
              <div className="delivery-strip" aria-label="Latest deliveries">
                {(overRuns[0]?.deliveries || []).map(ball => <span className={`delivery ${ball.wicket ? 'delivery-wicket' : ball.runs === 4 || ball.runs === 6 ? 'delivery-boundary' : ''}`} key={ball.seq}>{ball.wicket ? 'W' : ball.extraType ? `${ball.extras} ${ball.extraType === 'no_ball' ? 'nb' : ball.extraType === 'wide' ? 'wd' : ball.extraType === 'leg_bye' ? 'lb' : 'b'}` : ball.runs}</span>)}
                {!overRuns.length && <span className="empty-ball">Waiting for the first ball…</span>}
                <span className="strip-label">THIS OVER</span>
              </div>
            </div>

            <LivePlayersCard batters={liveBatters} bowlers={recentBowlers} score={score} />

            <div className="feed-head"><h2>Ball-by-ball</h2><span className="feed-count">{balls.length} deliveries</span></div>
            <div className="ball-feed" aria-live="polite" aria-label="Ball-by-ball commentary">
              {balls.slice(-12).reverse().map(ball => (
                <article className={`ball-row ${ball.wicket ? 'ball-row-wicket' : ''}`} key={ball.seq}>
                  <div className="ball-index"><span>{ball.over + 1}.{ball.ball}</span><b>{ball.wicket ? 'W' : ball.extraType ? `${ball.extras}${ball.extraType === 'no_ball' ? 'nb' : ball.extraType === 'wide' ? 'wd' : ball.extraType === 'leg_bye' ? 'lb' : 'b'}` : ball.runs}</b></div>
                  <div className="ball-copy"><p>{aiCommentaryEnabled ? (ball.commentary || 'A new delivery from the middle.') : 'Delivery update · AI commentary disabled.'}</p><small>{ball.batter} <span>·</span> {ball.bowler}</small></div>
                  <span className={`ball-points ${ball.runs === 4 || ball.runs === 6 ? 'highlight' : ''}`}>{ball.wicket ? 'OUT' : ball.runs === 4 ? 'FOUR' : ball.runs === 6 ? 'SIX' : ball.extras ? 'EXTRA' : 'LIVE'}</span>
                </article>
              ))}
              {!balls.length && <div className="empty-state"><span className="empty-icon">◉</span><strong>First ball coming up</strong><p>Settle in. The live feed will appear here.</p></div>}
            </div>
            {actionError && <div className="notice error-notice" role="alert">{actionError}<button onClick={() => setActionError('')} aria-label="Dismiss error">×</button></div>}
          </section>

          <section className={`scorecard-page ${activeTab !== 'scorecard' ? 'section-tab-hidden mobile-hidden' : ''}`} aria-label="Full match scorecard">
            <div className="scorecard-page-heading">
              <div><span className="eyebrow">THE COMPLETE INNINGS</span><h1>Scorecard<span className="green-period">.</span></h1></div>
              <span className="scorecard-live-label"><span className="live-dot" /> LIVE SCORECARD</span>
            </div>
            <div className="innings-switcher" role="group" aria-label="Choose innings">
              {[firstInnings, firstInnings + 1].map((inningsId, index) => {
                const inningsData = inningsScorecards.get(inningsId);
                const inningScore = inningsData?.score || { runs: 0, wickets: 0, overs: '0.0' };
                const summary = inningsSummaries.get(inningsId);
                const teamName = inningsData?.teamName || inningsTeamName(inningsId, summary);
                const label = inningsData?.label || inningsLabel(inningsId, summary);
                return (
                  <button
                    className={scorecardInnings === inningsId ? 'selected' : ''}
                    key={inningsId}
                    type="button"
                    aria-pressed={scorecardInnings === inningsId}
                    onClick={() => setScorecardInnings(inningsId)}
                  >
                    <span>{label}<small>{teamName} batting</small></span>
                    <strong>{inningScore.runs}/{inningScore.wickets}</strong>
                    <small>{inningScore.overs} ov</small>
                  </button>
                );
              })}
            </div>
            {match?.inningsSummaries?.[scorecardInnings]?.highlights?.length > 0 && (
              <section className="innings-highlights" aria-label="AI innings highlights">
                <div className="innings-highlights-heading">
                  <span className="eyebrow">INNINGS RECAP</span>
                  <span>{match.inningsSummaries[scorecardInnings].aiGenerated ? 'AI SELECTED · VERIFIED MATCH FACTS' : 'VERIFIED MATCH FACTS'}</span>
                </div>
                <ol>{match.inningsSummaries[scorecardInnings].highlights.map((highlight, index) => <li key={`${scorecardInnings}-${index}`}>{highlight}</li>)}</ol>
              </section>
            )}
            <ScorecardCard
              scorecard={selectedInningsScorecard.scorecard}
              score={selectedInningsScorecard.score}
              titleId="full-scorecard-title"
              label={inningsScorecards.get(scorecardInnings)?.label || inningsLabel(scorecardInnings, inningsSummaries.get(scorecardInnings))}
              teamName={inningsScorecards.get(scorecardInnings)?.teamName || inningsTeamName(scorecardInnings, inningsSummaries.get(scorecardInnings))}
            />
          </section>

          <aside className={`side-column ${['predictions', 'ask', 'chat'].includes(activeTab) ? '' : 'section-tab-hidden'}`} id="fan-zone">
            <section className={`panel prediction-panel ${activeTab !== 'predictions' ? 'section-tab-hidden' : ''}`} id="predictions">
              <div className="panel-title"><span className="panel-icon prediction-icon">✳</span><div><h2>Predict the over</h2><p>Call the runs. Climb the ranks.</p></div><span className="lock-tag">OVER {targetOver + 1}</span></div>
              <form onSubmit={submitPrediction}>
                <fieldset className="prediction-options" disabled={predictionBusy}>
                  <legend className="visually-hidden">Choose runs scored this over</legend>
                  {['0-5', '6-10', '11+'].map((bucket, index) => <label key={bucket} className={prediction === bucket ? 'choice-selected' : ''}><input type="radio" name="prediction" value={bucket} checked={prediction === bucket} onChange={event => setPrediction(event.target.value)} /><span>{bucket}<small>{index === 0 ? 'TIGHT' : index === 1 ? 'STEADY' : 'BIG OVER'}</small></span></label>)}
                </fieldset>
                <button className="primary-button prediction-submit" type="submit" disabled={!prediction || predictionBusy}>{predictionBusy ? 'Locking…' : 'Lock my prediction'} <span>→</span></button>
              </form>
              {predictionStatus && <p className="inline-success" role="status">{predictionStatus}</p>}
              <div className="points-note"><span>✦</span> <b>10 pts</b> exact call <span className="note-sep">·</span> <b>3 pts</b> one away</div>
            </section>

            <section className={`panel leaderboard-panel ${activeTab !== 'predictions' ? 'section-tab-hidden' : ''}`}>
              <div className="panel-title"><span className="panel-icon leaderboard-icon">♜</span><div><h2>Fan leaderboard</h2><p>Your predictions, your bragging rights.</p></div><button className="text-button" onClick={syncLeaderboard}>↻</button></div>
              <div className="leaderboard-list">
                {leaderboard.slice(0, 4).map((player, index) => <div className={`leader-row ${player._id === user?.id ? 'leader-self' : ''}`} key={player._id}><span className={`rank rank-${index + 1}`}>{String(index + 1).padStart(2, '0')}</span><span className="leader-avatar">{initials(player.name)}</span><span className="leader-name">{player.name}{player._id === user?.id && <small>YOU</small>}</span><b className="leader-points">{player.points}<small> pts</small></b></div>)}
                {!leaderboard.length && <div className="leader-empty">Make the first prediction to top the board.</div>}
              </div>
              {thisUser && <div className="your-rank"><span>YOUR SCORE</span><b>{thisUser.points} <small>PTS</small></b></div>}
            </section>

            <section className={`panel ask-panel ${activeTab !== 'ask' ? 'section-tab-hidden' : ''}`} id="ask-match">
              <div className="ask-heading"><span className="sparkle">✳</span><div><span className="eyebrow">YOUR MATCH, ANSWERED</span><h2>Ask the match</h2></div><span className="ai-pill">AI</span></div>
              <p className="ask-description">Curious about the numbers? Ask away. Answers are grounded in the live scorecard.</p>
              <form className="ask-form" onSubmit={submitQuestion}>
                <label className="visually-hidden" htmlFor="match-question">Ask a question about the match</label>
                <input id="match-question" value={question} onChange={event => setQuestion(event.target.value)} placeholder="Who is the top scorer?" maxLength={500} />
                <button type="submit" aria-label="Ask question" disabled={askBusy || !question.trim()}>{askBusy ? '…' : '↑'}</button>
              </form>
              {answer && <div className="answer-card" aria-live="polite"><span>✦</span>{answer}</div>}
            </section>

            <section className={`panel chat-panel ${activeTab !== 'chat' ? 'section-tab-hidden' : ''}`} id="fan-chat">
              <div className="panel-title"><span className="panel-icon chat-icon">☻</span><div><h2>Fan chat</h2><p><span className="live-dot" /> Matchday voices</p></div><span className="chat-count">{chat.length}</span></div>
              <div className="chat-messages" role="log" aria-label="Fan chat messages">
                {chat.length ? chat.slice(-20).map((message, index) => <div className="chat-message" key={message._id || `${message.userId}-${index}-${message.timestamp}`}><span className="chat-avatar">{initials(message.userName)}</span><div><div className="chat-meta"><b>{message.userName}</b><time>{new Date(message.timestamp).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}</time></div><p>{message.text}</p></div></div>) : <div className="chat-empty">No messages yet. Start the conversation.</div>}
                <div ref={chatEndRef} />
              </div>
              <form className="chat-form" onSubmit={submitChat}>
                <label className="visually-hidden" htmlFor="chat-message">Send a fan chat message</label>
                <input id="chat-message" value={chatText} onChange={event => setChatText(event.target.value)} placeholder={user ? 'Say something about the match…' : 'Log in to join the chat'} maxLength={280} onFocus={() => { if (!token) setAuthOpen(true); }} />
                <button type="submit" disabled={chatBusy || !chatText.trim()} aria-label="Send message">↗</button>
              </form>
              <div className="moderation-note">Keep it friendly · 5 messages / 10 sec</div>
            </section>
          </aside>
        </div>
        <footer className="page-footer">
          <a className="footer-brand" href="#home" onClick={() => navigateTo('home')}>
            <span className="brand-mark">K</span>
            <span><strong>Krikbuzz Live</strong><small>Every ball. Every fan.</small></span>
          </a>
          <nav className="footer-nav" aria-label="Footer navigation">
            <a href="#match" onClick={() => navigateTo('live')}>Match centre</a>
            <a href="#predictions" onClick={() => navigateTo('predictions')}>Predictions</a>
            <a href="#fan-zone" onClick={() => navigateTo('chat')}>Fan zone</a>
          </nav>
          <span className="footer-copy">© {new Date().getFullYear()} Krikbuzz Live</span>
        </footer>
      </main>

      <nav className="mobile-bottom-nav" aria-label="Mobile navigation">
        {[
          ['home', '⌂', 'Home'],
          ['live', '⌁', 'Live'],
          ['scorecard', '▤', 'Card'],
          ['predictions', '◎', 'Predict'],
          ['ask', '✦', 'Ask AI'],
          ['chat', '☏', 'Chat']
        ].map(([tab, icon, label]) => (
          <button type="button" key={tab} className={activeTab === tab ? 'active' : ''} aria-current={activeTab === tab ? 'page' : undefined} onClick={() => { setActiveTab(tab); setMobileNavOpen(false); if (tab === 'scorecard') setScorecardInnings(innings); }}>
            <span aria-hidden="true">{icon}</span><small>{label}</small>
          </button>
        ))}
      </nav>

      {authOpen && <div className="modal-backdrop" role="presentation" onMouseDown={event => { if (event.target === event.currentTarget) setAuthOpen(false); }}><section className="auth-modal" role="dialog" aria-modal="true" aria-labelledby="auth-title">
        <button className="modal-close" onClick={() => setAuthOpen(false)} aria-label="Close dialog">×</button>
        <span className="brand-mark modal-brand">K</span><span className="eyebrow">WELCOME TO THE STANDS</span><h2 id="auth-title">{authMode === 'signup' ? 'Join the conversation.' : 'Good to have you back.'}</h2><p>Make your call. Cheer your team. Own the moment.</p>
        <form onSubmit={submitAuth}>
          {authMode === 'signup' && <label>Your name<input name="name" required maxLength={50} placeholder="How should fans know you?" autoComplete="name" /></label>}
          <label>Email address<input name="email" type="email" required autoComplete="email" placeholder="you@example.com" /></label>
          <label>Password<input name="password" type="password" minLength={8} required autoComplete={authMode === 'signup' ? 'new-password' : 'current-password'} placeholder="At least 8 characters" /></label>
          {authError && <div className="auth-error" role="alert">{authError}</div>}
          <button className="primary-button" disabled={authBusy}>{authBusy ? 'One moment…' : authMode === 'signup' ? 'Create your account' : 'Log in to Krikbuzz'} <span>→</span></button>
        </form>
        <div className="auth-switch">{authMode === 'signup' ? 'Already in the stands?' : 'New to the matchday?'} <button onClick={() => { setAuthMode(authMode === 'signup' ? 'login' : 'signup'); setAuthError(''); }}>{authMode === 'signup' ? 'Log in' : 'Create account'}</button></div>
      </section></div>}
    </div>
  );
}

export default App;
