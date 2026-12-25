import { WebSocketServer, WebSocket } from 'ws';
import { randomUUID } from 'node:crypto';
import { createClient } from 'redis';
import { getBalls } from './database.js';

const clientsByMatch = new Map();
const instanceId = randomUUID();
const REDIS_CHANNEL = 'krikbuzz:realtime:v1';
let redisPublisher;
let realtimeReady = Promise.resolve();

function send(socket, message) {
  if (socket.readyState === WebSocket.OPEN) socket.send(JSON.stringify(message));
}

function deliverLocally(matchId, message) {
  for (const socket of clientsByMatch.get(matchId) ?? []) {
    if (!socket.ready) {
      socket.pending.push(message);
      continue;
    }
    send(socket, message);
  }
}

export function broadcast(matchId, message) {
  deliverLocally(matchId, message);
  if (redisPublisher?.isReady) {
    void redisPublisher.publish(REDIS_CHANNEL, JSON.stringify({ origin: instanceId, matchId, message }))
      .catch(error => console.error('Redis WebSocket publish failed:', error));
  }
}

export function attachRealtime(server) {
  const wss = new WebSocketServer({ noServer: true });

  if (process.env.REDIS_URL) {
    redisPublisher = createClient({ url: process.env.REDIS_URL });
    const redisSubscriber = redisPublisher.duplicate();
    redisPublisher.on('error', error => console.error('Redis publisher error:', error));
    redisSubscriber.on('error', error => console.error('Redis subscriber error:', error));
    realtimeReady = Promise.all([redisPublisher.connect(), redisSubscriber.connect()])
      .then(() => redisSubscriber.subscribe(REDIS_CHANNEL, payload => {
        try {
          const event = JSON.parse(payload);
          if (event.origin !== instanceId && typeof event.matchId === 'string' && event.message) {
            deliverLocally(event.matchId, event.message);
          }
        } catch (error) {
          console.error('Invalid Redis WebSocket event:', error);
        }
      }))
      .then(() => console.log('Redis WebSocket pub/sub enabled.'));
  }

  server.on('upgrade', async (request, socket, head) => {
    const url = new URL(request.url, 'http://localhost');
    if (url.pathname !== '/ws') {
      socket.destroy();
      return;
    }
    const matchId = url.searchParams.get('matchId') || 'demo';
    const sinceValue = Number(url.searchParams.get('since') || 0);
    const since = Number.isSafeInteger(sinceValue) && sinceValue >= 0 ? sinceValue : 0;

    wss.handleUpgrade(request, socket, head, client => {
      client.matchId = matchId;
      client.lastSeq = since;
      client.ready = false;
      client.pending = [];
      if (!clientsByMatch.has(matchId)) clientsByMatch.set(matchId, new Set());
      clientsByMatch.get(matchId).add(client);

      client.on('close', () => {
        const clients = clientsByMatch.get(matchId);
        clients?.delete(client);
        if (clients?.size === 0) clientsByMatch.delete(matchId);
      });

      void (async () => {
        try {
          const replay = await getBalls(matchId, since);
          for (const ball of replay) {
            send(client, { type: 'ball', ...ball });
            client.lastSeq = Math.max(client.lastSeq, ball.seq);
          }
          client.pending.sort((a, b) => (a.seq ?? 0) - (b.seq ?? 0));
          for (const message of client.pending) {
            if (message.type !== 'ball' || message.seq > client.lastSeq) {
              send(client, message);
              if (message.type === 'ball') client.lastSeq = message.seq;
            }
          }
          client.pending = [];
          client.ready = true;
        } catch (error) {
          console.error('WebSocket replay failed:', error);
          client.close(1011, 'Unable to replay match feed');
        }
      })();
    });
  });
  return wss;
}

export function waitForRealtime() {
  return realtimeReady;
}
