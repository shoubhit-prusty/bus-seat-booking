import pg from 'pg';
import { config } from './config.js';

const RECONNECT_MS = 2_000;
const HEARTBEAT_MS = 25_000;

// Pushes "seats changed" to open browsers. PostgreSQL's LISTEN/NOTIFY carries
// the message between servers, so it works with any number of them.
export function createLive() {
  const watchers = new Map(); // tripId -> Set of open responses
  let client;
  let isStopped = false;

  const send = (stream) => stream.write('data: changed\n\n');

  async function connect() {
    if (isStopped) return;
    const current = new pg.Client({ connectionString: config.databaseUrl, keepAlive: true });
    client = current;
    let hasFailed = false;
    const retry = (error) => {
      if (hasFailed || isStopped) return;
      hasFailed = true;
      console.error('Live updates disconnected, trying again:', error?.message ?? 'connection closed');
      current.end().catch(() => {});
      setTimeout(connect, RECONNECT_MS).unref();
    };
    current.on('error', retry);
    current.on('end', retry);
    current.on('notification', ({ payload }) => watchers.get(Number(payload))?.forEach(send));
    try {
      await current.connect();
      await current.query('LISTEN trip_changed');
      // Something may have changed while disconnected, so refresh everybody.
      watchers.forEach((streams) => streams.forEach(send));
    } catch (error) {
      retry(error);
    }
  }

  const heartbeat = setInterval(() => {
    watchers.forEach((streams) => streams.forEach((stream) => stream.write(': still here\n\n')));
  }, HEARTBEAT_MS).unref();

  return {
    start: connect,
    watch(tripId, stream) {
      const streams = watchers.get(tripId) ?? new Set();
      watchers.set(tripId, streams.add(stream));
      stream.on('close', () => {
        streams.delete(stream);
        if (!streams.size && watchers.get(tripId) === streams) watchers.delete(tripId);
      });
      stream.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache', connection: 'close', 'x-accel-buffering': 'no' });
      stream.write(': connected\n\n');
    },
    async stop() {
      isStopped = true;
      clearInterval(heartbeat);
      watchers.forEach((streams) => streams.forEach((stream) => stream.end()));
      await client?.end().catch(() => {});
    },
  };
}
