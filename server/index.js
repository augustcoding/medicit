import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import express from 'express';
import { assertConfig, config } from './config.js';
import { runChat } from './chat.js';
import { publicError } from './errors.js';

export { publicError };

const __filename = fileURLToPath(import.meta.url);
const isMain = process.argv[1] && path.resolve(process.argv[1]) === path.resolve(__filename);

const MAX_CONCURRENT_GENERATIONS = 3;

/** Per-app fixed-window limiter keyed by client IP. */
function createRateLimiter() {
  const rateBuckets = new Map();
  return function rateLimit(req, res, next) {
    const now = Date.now();
    const key = req.ip || req.socket?.remoteAddress || 'unknown';
    let bucket = rateBuckets.get(key);
    if (!bucket || now >= bucket.resetAt) {
      bucket = { count: 0, resetAt: now + config.rateLimit.windowMs };
      rateBuckets.set(key, bucket);
    }
    if (bucket.count >= config.rateLimit.max) {
      const retryAfterSeconds = Math.max(1, Math.ceil((bucket.resetAt - now) / 1000));
      res.setHeader('Retry-After', String(retryAfterSeconds));
      return res.status(429).json({
        error: {
          code: 'LOCAL_RATE_LIMIT',
          message: `You've reached the local request limit for this session. Please try again in about ${Math.ceil(retryAfterSeconds / 60)} minute${retryAfterSeconds > 60 ? 's' : ''}.`,
          retryAfterSeconds,
        },
      });
    }
    bucket.count += 1;

    if (rateBuckets.size > 500) {
      for (const [bucketKey, value] of rateBuckets) {
        if (now >= value.resetAt) rateBuckets.delete(bucketKey);
      }
    }
    return next();
  };
}

export function sanitizeHistory(value) {
  if (!Array.isArray(value)) return [];
  return value
    .slice(-8)
    .map((turn) => {
      if (!turn || typeof turn !== 'object') return null;
      const role = turn.role === 'assistant' ? 'assistant' : turn.role === 'user' ? 'user' : null;
      if (!role || typeof turn.content !== 'string') return null;
      const content = turn.content.trim().slice(0, 1200);
      return content ? { role, content } : null;
    })
    .filter(Boolean)
    .slice(-6);
}

export function createApp({ runChatImpl = runChat } = {}) {
  const app = express();
  const rateLimit = createRateLimiter();
  let activeGenerations = 0;
  app.disable('x-powered-by');
  app.set('trust proxy', false);

  app.use((req, res, next) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('X-Frame-Options', 'DENY');
    res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
    res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');
    next();
  });
  app.use(express.json({ limit: '64kb' }));

  app.get('/api/health', (_req, res) => {
    const problems = assertConfig();
    res.status(problems.length ? 503 : 200).json({
      ok: problems.length === 0,
      problems,
      model: config.model,
      fallback_model: config.fallbackModel || null,
      citation_audit: config.citationAudit,
    });
  });

  app.post('/api/chat', rateLimit, async (req, res) => {
    const problems = assertConfig();
    if (problems.length > 0) {
      return res.status(503).json({
        error: {
          code: 'CONFIG',
          message: 'MediCite is not configured yet. Add API_KEY to the .env file and restart the server.',
        },
      });
    }

    const body = req.body && typeof req.body === 'object' ? req.body : {};
    const message = typeof body.message === 'string' ? body.message.trim() : '';
    if (message.length < 2) {
      return res.status(400).json({ error: { code: 'BAD_REQUEST', message: 'Type a medical question to get started.' } });
    }
    if (message.length > config.maxMessageLength) {
      return res.status(400).json({
        error: {
          code: 'BAD_REQUEST',
          message: `That question is a little too long. Please keep it under ${config.maxMessageLength.toLocaleString('en-US')} characters.`,
        },
      });
    }
    const history = sanitizeHistory(body.history);

    if (activeGenerations >= MAX_CONCURRENT_GENERATIONS) {
      res.setHeader('Retry-After', '10');
      return res.status(429).json({
        error: { code: 'LOCAL_BUSY', message: 'MediCite is handling several questions right now. Please try again in a few seconds.' },
      });
    }

    res.status(200);
    res.setHeader('Content-Type', 'application/x-ndjson; charset=utf-8');
    res.setHeader('Cache-Control', 'no-cache, no-transform');
    res.setHeader('X-Accel-Buffering', 'no');
    res.flushHeaders();

    const controller = new AbortController();
    res.on('close', () => {
      if (!res.writableEnded) controller.abort();
    });

    const send = (event) => {
      if (res.writableEnded || res.destroyed) return;
      try {
        res.write(`${JSON.stringify(event)}\n`);
      } catch {
        // The client disconnected; the close handler will abort the work.
      }
    };

    activeGenerations += 1;
    try {
      await runChatImpl({
        message,
        history,
        signal: controller.signal,
        emit: send,
      });
    } catch (error) {
      if (!controller.signal.aborted) {
        const code = error?.code || 'INTERNAL';
        if (code !== 'LLM_RATE_LIMITED' && code !== 'ABORTED') {
          console.error(`[chat] ${code}: ${String(error?.message || error).slice(0, 300)}`);
        }
        send({ type: 'error', error: publicError(error) });
      }
    } finally {
      activeGenerations -= 1;
      if (!res.writableEnded) res.end();
    }
  });

  app.use('/api', (_req, res) => {
    res.status(404).json({ error: { code: 'NOT_FOUND', message: 'API endpoint not found.' } });
  });

  if (fs.existsSync(path.join(config.distDir, 'index.html'))) {
    app.use(
      express.static(config.distDir, {
        index: false,
        setHeaders(res, filePath) {
          if (filePath.includes(`${path.sep}assets${path.sep}`)) {
            res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
          }
        },
      }),
    );
    app.use((req, res, next) => {
      if (req.method !== 'GET' || req.path.startsWith('/api/')) return next();
      res.setHeader('Cache-Control', 'no-cache');
      return res.sendFile(path.join(config.distDir, 'index.html'));
    });
  } else {
    app.get('/', (_req, res) => {
      res
        .status(200)
        .type('text/plain')
        .send('MediCite API is running. Run "npm run build" to build the web app, or use "npm run dev" during development.');
    });
  }

  // JSON error handler for malformed or oversized request bodies.
  app.use((error, _req, res, _next) => {
    if (res.headersSent) return;
    const status = error?.status === 413 ? 413 : 400;
    res.status(status).json({
      error: {
        code: 'BAD_REQUEST',
        message: status === 413 ? 'The request is too large.' : 'The request body could not be read.',
      },
    });
  });

  return app;
}

export function startServer(port = config.port) {
  const app = createApp();
  return app.listen(port, () => {
    const missing = assertConfig();
    console.log(`MediCite running at http://localhost:${port}`);
    console.log(`Model: ${config.model}${config.fallbackModel ? ` (backup: ${config.fallbackModel})` : ''}`);
    if (missing.length) console.warn(`Configuration warning: ${missing.join('; ')}`);
  });
}

if (isMain) {
  startServer();
}
