// Stateless Event Worker (generic reference implementation)
// Runs as a lightweight container (Docker / Sliplane / Fly.io / Railway).
// Owns NO data: Supabase owns tables, admission, enrichment state and webhook logs.
//
// Highlights:
// - Event-driven via Postgres LISTEN/NOTIFY (with exponential reconnect backoff + 30s fallback poll)
// - Burst coalescing: at most 1 live drain in flight + 1 queued follow-up
// - Reserved live slot so heavy background jobs never starve the <= 8s enrichment window
// - Privacy by default: /healthz and logs emit counts & latency ONLY — never message bodies or prompts

import http from 'node:http';

const PORT = Number(process.env.PORT || 8080);
const LISTEN_CHANNEL = process.env.WORKER_LISTEN_CHANNEL || 'event_brain_enrich';
const FALLBACK_POLL_MS = Math.min(60000, Math.max(1000, Number(process.env.WORKER_POLL_MS || 30000)));
const MAX_CONCURRENT = Math.max(2, Number(process.env.WORKER_MAX_CONCURRENT || 4));
const RESERVED_LIVE_SLOTS = 1;
const RECONNECT_BACKOFF_S = [1, 2, 5, 10, 30];

const state = {
  startedAt: new Date().toISOString(),
  commit: process.env.SOURCE_COMMIT || process.env.GIT_SHA || 'dev',
  listen: 'off', // 'off' | 'listening' | 'reconnecting'
  lastNotifyAt: null,
  activeLive: 0,
  activeBackground: 0,
  drainInFlight: false,
  drainQueued: false,
  shuttingDown: false,
  usage24h: {
    live_calls: 0,
    background_calls: 0,
    dropped_noise: 0,
    errors: 0,
    last_ms: null,
  },
};

function logMetric(event, fields) {
  // Structured metric log ONLY — never log email bodies, prompts or customer text.
  console.log(JSON.stringify({ ts: new Date().toISOString(), event, ...fields }));
}

/**
 * Replace this stub with your Supabase / Postgres job claim + enrichment call.
 * Pattern:
 *   1. Claim next pending event from public.events (not yet in public.event_enrichments)
 *   2. Run deterministic privacy & noise filter (0 LLM calls)
 *   3. Resolve entity + facts/tasks/decisions and classify with your model provider
 *   4. Dispatch signed webhook within <= 8s budget and record in public.event_enrichments
 */
async function drainPendingLiveEvents() {
  if (state.shuttingDown) return;
  if (state.drainInFlight) {
    state.drainQueued = true;
    return;
  }

  state.drainInFlight = true;
  state.activeLive += 1;
  const t0 = Date.now();
  try {
    // Wire your Supabase claim + supabase/functions/enrich-and-dispatch call here.
    const ms = Date.now() - t0;
    state.usage24h.live_calls += 1;
    state.usage24h.last_ms = ms;
    logMetric('enrich_live_round', { ms, status: 'ok' });
  } catch (err) {
    state.usage24h.errors += 1;
    logMetric('enrich_live_round', { ms: Date.now() - t0, status: 'error', code: err?.code || 'unknown' });
  } finally {
    state.activeLive -= 1;
    state.drainInFlight = false;
    if (state.drainQueued && !state.shuttingDown) {
      state.drainQueued = false;
      setImmediate(drainPendingLiveEvents);
    }
  }
}

/**
 * Concurrency guard for slower background jobs (morning briefs, document summaries).
 * Never consumes the reserved live enrichment slot.
 */
export function canRunBackgroundJob() {
  const maxBg = Math.max(1, MAX_CONCURRENT - RESERVED_LIVE_SLOTS);
  return !state.shuttingDown && state.activeBackground < maxBg;
}

/**
 * Connects a dedicated session-mode Postgres client to LISTEN <channel>.
 * IMPORTANT: Use a direct/session pooler DSN (port 5432), never a transaction pooler (port 6543).
 */
async function startListenLoop(createPgClient) {
  const dsn = process.env.WORKER_LISTEN_DSN;
  if (!dsn || !createPgClient) {
    state.listen = 'off';
    logMetric('listen_disabled', { reason: dsn ? 'no_pg_driver' : 'missing_dsn' });
    return;
  }

  let attempt = 0;
  while (!state.shuttingDown) {
    let client;
    try {
      client = createPgClient(dsn);
      await client.connect();
      await client.query(`LISTEN ${LISTEN_CHANNEL}`);
      state.listen = 'listening';
      attempt = 0;
      logMetric('listen_connected', { channel: LISTEN_CHANNEL });

      // Catch-up round immediately after (re)connect
      await drainPendingLiveEvents();

      await new Promise((resolve) => {
        client.on('notification', () => {
          state.lastNotifyAt = Date.now();
          drainPendingLiveEvents();
        });
        client.on('error', () => resolve());
        client.on('end', () => resolve());
      });
    } catch {
      // Handled by reconnect backoff below
    } finally {
      try { await client?.end(); } catch { /* ignore */ }
    }

    if (state.shuttingDown) break;
    state.listen = 'reconnecting';
    const waitS = RECONNECT_BACKOFF_S[Math.min(attempt, RECONNECT_BACKOFF_S.length - 1)];
    attempt += 1;
    logMetric('listen_reconnect', { wait_s: waitS });
    await new Promise((r) => setTimeout(r, waitS * 1000));
  }
}

function healthSnapshot() {
  return {
    status: state.shuttingDown ? 'draining' : 'ok',
    commit: state.commit,
    started_at: state.startedAt,
    listen: state.listen,
    last_notify_age_s: state.lastNotifyAt ? Math.round((Date.now() - state.lastNotifyAt) / 1000) : null,
    slots: {
      max_concurrent: MAX_CONCURRENT,
      reserved_live: RESERVED_LIVE_SLOTS,
      active_live: state.activeLive,
      active_background: state.activeBackground,
    },
    usage_24h: state.usage24h,
  };
}

const server = http.createServer((req, res) => {
  if (req.method === 'GET' && req.url === '/healthz') {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify(healthSnapshot()));
    return;
  }

  if (req.method === 'POST' && req.url === '/drain') {
    const expected = process.env.WORKER_INBOUND_TOKEN;
    const provided = req.headers['x-api-key'];
    if (!expected) {
      res.writeHead(503, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: 'worker_token_not_configured' }));
      return;
    }
    if (provided !== expected) {
      res.writeHead(401, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: 'unauthorized' }));
      return;
    }
    drainPendingLiveEvents();
    res.writeHead(202, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ accepted: true }));
    return;
  }

  res.writeHead(404, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify({ error: 'not_found' }));
});

const pollTimer = setInterval(() => {
  if (!state.shuttingDown) drainPendingLiveEvents();
}, FALLBACK_POLL_MS);
pollTimer.unref();

server.listen(PORT, () => {
  logMetric('worker_started', { port: PORT, fallback_poll_ms: FALLBACK_POLL_MS, max_concurrent: MAX_CONCURRENT });
  startListenLoop(null);
});

for (const sig of ['SIGTERM', 'SIGINT']) {
  process.on(sig, () => {
    state.shuttingDown = true;
    clearInterval(pollTimer);
    logMetric('worker_shutdown', { signal: sig });
    server.close(() => process.exit(0));
    setTimeout(() => process.exit(0), 10000).unref();
  });
}
