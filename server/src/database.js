import crypto from 'node:crypto';
import mongoose from 'mongoose';

const userSchema = new mongoose.Schema({
  email: { type: String, required: true, unique: true, lowercase: true, trim: true },
  name: { type: String, required: true, trim: true },
  passwordHash: { type: String, required: true },
  role: { type: String, enum: ['fan', 'admin'], default: 'fan' }
}, { timestamps: true });

const matchSchema = new mongoose.Schema({
  _id: String,
  title: String,
  home: String,
  away: String,
  status: String,
  innings: Number,
  target: Number,
  oversLimit: { type: Number, default: 50 },
  wicketsLimit: { type: Number, default: 10 },
  superOverNumber: { type: Number, default: 0 },
  tossWinner: { type: String, enum: ['IND', 'AUS'] },
  tossDecision: { type: String, enum: ['bat', 'bowl'] },
  battingFirst: { type: String, enum: ['IND', 'AUS'] },
  aiCommentaryEnabled: { type: Boolean, default: true },
  inningsSummaries: { type: mongoose.Schema.Types.Mixed, default: {} },
  updatedAt: Date
}, { versionKey: false });

const ballSchema = new mongoose.Schema({
  matchId: { type: String, index: true },
  seq: Number,
  innings: Number,
  over: Number,
  oversLimit: Number,
  wicketsLimit: Number,
  superOverNumber: { type: Number, default: 0 },
  battingTeam: { type: String, enum: ['IND', 'AUS'] },
  ball: Number,
  runs: Number,
  wicket: Boolean,
  extras: Number,
  legal: Boolean,
  batter: String,
  batterRuns: Number,
  striker: String,
  nonStriker: String,
  nextStriker: String,
  nextNonStriker: String,
  runsCompleted: { type: Number, default: 0 },
  bowler: String,
  extraType: { type: String, enum: ['wide', 'no_ball', 'bye', 'leg_bye'] },
  wicketType: { type: String, enum: ['bowled', 'caught', 'lbw', 'stumped', 'run_out', 'hit_wicket', 'hit_ball_twice', 'obstructing_field'] },
  dismissedBatter: String,
  freeHit: { type: Boolean, default: false },
  commentaryLocked: { type: Boolean, default: false },
  powerplay: Number,
  maxOutsideCircle: Number,
  matchBall: String,
  commentary: String,
  timestamp: Date
}, { versionKey: false });
ballSchema.index({ matchId: 1, seq: 1 }, { unique: true });

const predictionSchema = new mongoose.Schema({
  matchId: String,
  userId: String,
  userName: String,
  innings: Number,
  over: Number,
  bucket: String,
  points: { type: Number, default: 0 },
  scored: { type: Boolean, default: false }
}, { versionKey: false });
predictionSchema.index({ matchId: 1, userId: 1, innings: 1, over: 1 }, { unique: true });

const chatSchema = new mongoose.Schema({
  matchId: String,
  userId: String,
  userName: String,
  text: String,
  timestamp: Date
}, { versionKey: false });

const ruleEventSchema = new mongoose.Schema({
  matchId: { type: String, index: true },
  innings: Number,
  type: { type: String, enum: ['drs_review', 'dls_revision'] },
  team: String,
  ballSeq: Number,
  outcome: String,
  details: mongoose.Schema.Types.Mixed,
  timestamp: Date
}, { versionKey: false });

const User = mongoose.model('User', userSchema);
const Match = mongoose.model('Match', matchSchema);
const Ball = mongoose.model('Ball', ballSchema);
const Prediction = mongoose.model('Prediction', predictionSchema);
const ChatMessage = mongoose.model('ChatMessage', chatSchema);
const RuleEvent = mongoose.model('RuleEvent', ruleEventSchema);

const memory = {
  users: new Map(),
  matches: new Map(),
  balls: new Map(),
  predictions: new Map(),
  chat: new Map(),
  ruleEvents: new Map()
};

let connectedToMongo = false;
const bucketOrder = ['0-5', '6-10', '11+'];
const keyFor = (...parts) => parts.join(':');
const list = (map, key) => map.get(key) ?? [];

export async function connectDatabase() {
  if (!process.env.MONGO_URI) {
    console.warn('MONGO_URI is not set; using in-memory demo storage.');
    return;
  }
  await mongoose.connect(process.env.MONGO_URI);
  connectedToMongo = true;
  console.log('Connected to MongoDB.');
}

export const isPersistent = () => connectedToMongo;

export async function findUserByEmail(email) {
  return connectedToMongo
    ? User.findOne({ email: email.toLowerCase() }).lean()
    : [...memory.users.values()].find(user => user.email === email.toLowerCase()) ?? null;
}

export async function findUserById(id) {
  return connectedToMongo ? User.findById(id).lean() : memory.users.get(id) ?? null;
}

export async function createUser(user) {
  if (connectedToMongo) {
    const created = await User.create(user);
    return created.toObject();
  }
  if ([...memory.users.values()].some(existing => existing.email === user.email.toLowerCase())) {
    const error = new Error('An account with that email already exists.');
    error.code = 11000;
    throw error;
  }
  const created = { ...user, _id: user._id ?? crypto.randomUUID() };
  memory.users.set(created._id, created);
  return created;
}

export async function ensureMatch(match) {
  if (connectedToMongo) {
    await Match.updateOne({ _id: match._id }, { $setOnInsert: match }, { upsert: true });
    return Match.findById(match._id).lean();
  }
  if (!memory.matches.has(match._id)) memory.matches.set(match._id, { ...match });
  return memory.matches.get(match._id);
}

export async function getMatch(id) {
  return connectedToMongo ? Match.findById(id).lean() : memory.matches.get(id) ?? null;
}

export async function updateMatch(id, update) {
  if (connectedToMongo) return Match.findByIdAndUpdate(id, update, { returnDocument: 'after' }).lean();
  const match = memory.matches.get(id);
  if (!match) return null;
  Object.assign(match, update);
  return match;
}

export async function getMatches() {
  return connectedToMongo ? Match.find().lean() : [...memory.matches.values()];
}

export async function getNextSequence(matchId) {
  if (connectedToMongo) {
    const last = await Ball.findOne({ matchId }).sort({ seq: -1 }).select('seq').lean();
    return (last?.seq ?? 0) + 1;
  }
  return list(memory.balls, matchId).length + 1;
}

export async function saveBall(matchId, ball) {
  if (connectedToMongo) return (await Ball.create({ ...ball, matchId })).toObject();
  const balls = list(memory.balls, matchId);
  balls.push({ ...ball, matchId });
  memory.balls.set(matchId, balls);
  return balls[balls.length - 1];
}

export async function updateBallCommentary(matchId, seq, commentary) {
  if (connectedToMongo) {
    await Ball.updateOne({ matchId, seq, commentaryLocked: { $ne: true } }, { $set: { commentary } });
    return;
  }
  const ball = list(memory.balls, matchId).find(item => item.seq === seq);
  if (ball && !ball.commentaryLocked) ball.commentary = commentary;
}

export async function updateBallResult(matchId, seq, update) {
  if (connectedToMongo) {
    return Ball.findOneAndUpdate({ matchId, seq }, { $set: update }, { returnDocument: 'after' }).lean();
  }
  const ball = list(memory.balls, matchId).find(item => item.seq === seq);
  if (!ball) return null;
  Object.assign(ball, update);
  return ball;
}

export async function updateBowlerAssignments(matchId, innings, assignments) {
  if (assignments.length === 0) return;
  if (connectedToMongo) {
    await Ball.bulkWrite(assignments.map(({ over, bowler }) => ({
      updateMany: {
        filter: { matchId, innings, over },
        update: { $set: { bowler } }
      }
    })));
    return;
  }
  const byOver = new Map(assignments.map(({ over, bowler }) => [over, bowler]));
  for (const ball of list(memory.balls, matchId)) {
    if (ball.innings === innings && byOver.has(ball.over)) ball.bowler = byOver.get(ball.over);
  }
}

export async function getBalls(matchId, since = 0) {
  if (connectedToMongo) return Ball.find({ matchId, seq: { $gt: since } }).sort({ seq: 1 }).lean();
  return list(memory.balls, matchId).filter(ball => ball.seq > since).sort((a, b) => a.seq - b.seq);
}

export async function getAllBalls(matchId) {
  return connectedToMongo
    ? Ball.find({ matchId }).sort({ seq: 1 }).lean()
    : list(memory.balls, matchId);
}

export async function savePrediction(prediction) {
  if (connectedToMongo) return (await Prediction.create(prediction)).toObject();
  const key = keyFor(prediction.matchId, prediction.userId, prediction.innings, prediction.over);
  if (memory.predictions.has(key)) {
    const error = new Error('You have already predicted this over.');
    error.code = 11000;
    throw error;
  }
  memory.predictions.set(key, { ...prediction });
  return prediction;
}

export async function scorePredictions(matchId, innings, over, actualRuns) {
  if (connectedToMongo) {
    const docs = await Prediction.find({ matchId, innings, over, scored: false });
    await Promise.all(docs.map(async prediction => {
      const actual = actualRuns <= 5 ? 0 : actualRuns <= 10 ? 1 : 2;
      const guessed = bucketOrder.indexOf(prediction.bucket);
      prediction.points = guessed === actual ? 10 : Math.abs(guessed - actual) === 1 ? 3 : 0;
      prediction.scored = true;
      await prediction.save();
    }));
    return;
  }
  for (const prediction of memory.predictions.values()) {
    if (prediction.matchId !== matchId || prediction.innings !== innings || prediction.over !== over || prediction.scored) continue;
    const actual = actualRuns <= 5 ? 0 : actualRuns <= 10 ? 1 : 2;
    const guessed = bucketOrder.indexOf(prediction.bucket);
    prediction.points = guessed === actual ? 10 : Math.abs(guessed - actual) === 1 ? 3 : 0;
    prediction.scored = true;
  }
}

export async function getLeaderboard(matchId) {
  if (connectedToMongo) {
    return Prediction.aggregate([
      { $match: { matchId } },
      { $group: { _id: '$userId', name: { $first: '$userName' }, points: { $sum: '$points' }, predictions: { $sum: 1 } } },
      { $sort: { points: -1, name: 1 } },
      { $limit: 50 }
    ]);
  }
  const totals = new Map();
  for (const prediction of memory.predictions.values()) {
    if (prediction.matchId !== matchId) continue;
    const total = totals.get(prediction.userId) ?? { _id: prediction.userId, name: prediction.userName, points: 0, predictions: 0 };
    total.points += prediction.points;
    total.predictions += 1;
    totals.set(prediction.userId, total);
  }
  return [...totals.values()].sort((a, b) => b.points - a.points || a.name.localeCompare(b.name)).slice(0, 50);
}

export async function getPredictionsForOver(matchId, innings, over) {
  if (connectedToMongo) return Prediction.find({ matchId, innings, over }).lean();
  return [...memory.predictions.values()].filter(item => item.matchId === matchId && item.innings === innings && item.over === over);
}

export async function saveChatMessage(message) {
  if (connectedToMongo) return (await ChatMessage.create(message)).toObject();
  const messages = list(memory.chat, message.matchId);
  messages.push(message);
  memory.chat.set(message.matchId, messages);
  return message;
}

export async function saveRuleEvent(event) {
  if (connectedToMongo) return (await RuleEvent.create(event)).toObject();
  const events = list(memory.ruleEvents, event.matchId);
  events.push(event);
  memory.ruleEvents.set(event.matchId, events);
  return event;
}

export async function getRuleEvents(matchId) {
  return connectedToMongo
    ? RuleEvent.find({ matchId }).sort({ timestamp: 1 }).lean()
    : list(memory.ruleEvents, matchId);
}

export async function getRecentChat(matchId, limit = 50) {
  if (connectedToMongo) return ChatMessage.find({ matchId }).sort({ timestamp: -1 }).limit(limit).lean().then(items => items.reverse());
  return list(memory.chat, matchId).slice(-limit);
}
