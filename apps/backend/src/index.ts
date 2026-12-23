import express, { type ErrorRequestHandler } from 'express';
import { createServer } from 'node:http';
import { createServer as secureServer } from 'node:https';
import { randomUUID } from 'node:crypto';
import { Server } from 'socket.io';
import mongoose from 'mongoose';
import { ZodError } from 'zod';
import { configuration } from './config';
import { connect, Fault } from './models';
import { routes } from './routes';

async function start() {
  const config = configuration(process.env);
  const app = express();
  app.disable('x-powered-by');
  const http = config.tls ? secureServer(config.tls, app) : createServer(app);
  http.headersTimeout = 10000;
  http.requestTimeout = 30000;
  http.maxHeadersCount = 64;
  let closing = false;
  const allow = (origin?: string) => !origin || config.origins.includes(origin);
  app.use((req, res, next) => {
    res.set({
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
      'Referrer-Policy': 'no-referrer',
      'Content-Security-Policy': "default-src 'none'; frame-ancestors 'none'; base-uri 'none'",
      'X-Frame-Options': 'DENY',
    });
    if (config.tls) res.set('Strict-Transport-Security', 'max-age=31536000');
    const origin = req.headers.origin;
    if (!allow(origin)) return res.sendStatus(403);
    if (origin) {
      res.vary('Origin');
      res.set({
        'Access-Control-Allow-Origin': origin,
        'Access-Control-Allow-Headers': 'Content-Type, Authorization',
        'Access-Control-Allow-Methods': 'GET, POST, PUT, DELETE, OPTIONS',
      });
    }
    if (req.method === 'OPTIONS') return res.sendStatus(204);
    if (req.path.startsWith('/v1/')) {
      const id = randomUUID();
      res.set('X-Request-Id', id);
      res.on('finish', () =>
        console.log(
          JSON.stringify({ event: 'request', id, status: res.statusCode, method: req.method }),
        ),
      );
    }
    next();
  });
  app.get('/healthz', (_req, res) => {
    res.json({ status: 'ok', service: 'watch-monitor' });
  });
  app.get('/readyz', async (_req, res) => {
    let ready = false;
    if (!closing && config.enabled && mongoose.connection.readyState === 1) {
      try {
        const ping = await mongoose.connection.db!.command({ ping: 1 }, { timeoutMS: 2500 });
        ready = !closing && ping.ok === 1;
      } catch {
        /* Remain unavailable until the next successful probe. */
      }
    }
    res.status(ready ? 200 : 503).json({ ready });
  });
  let io: Server | undefined;
  if (config.enabled) {
    await connect(config);
    io = new Server(http, {
      serveClient: false,
      transports: ['websocket'],
      maxHttpBufferSize: 16384,
      connectTimeout: 10000,
      allowRequest: (req, done) => done(null, allow(req.headers.origin)),
    });
    app.use(
      '/v1',
      express.json({ limit: '512kb', strict: true, inflate: false }),
      routes(config, io),
    );
  }
  app.use((_req, res) => {
    res.status(404).json({ error: 'not_found' });
  });
  const errors: ErrorRequestHandler = (err, _req, res, _next) => {
    const failure =
      err instanceof Fault
        ? err
        : err instanceof ZodError
          ? new Fault(422, 'validation')
          : err.type === 'entity.too.large'
            ? new Fault(413, 'too_large')
            : err.type === 'entity.parse.failed'
              ? new Fault(400, 'invalid_json')
              : err.type === 'encoding.unsupported'
                ? new Fault(415, 'unsupported_encoding')
                : new Fault(503, 'unavailable');
    res.status(failure.status).json({ error: failure.code });
  };
  app.use(errors);
  http.on('error', () => {
    console.error(JSON.stringify({ event: 'listen_failed' }));
    process.exit(1);
  });
  http.listen(config.PORT, config.HOST, () =>
    console.log(
      JSON.stringify({
        event: 'listening',
        port: config.PORT,
        sync: config.enabled,
        tls: !!config.tls,
      }),
    ),
  );
  async function shutdown() {
    if (closing) return;
    closing = true;
    setTimeout(() => process.exit(1), 15000).unref();
    if (io) await io.close();
    else await new Promise<void>((resolve) => http.close(() => resolve()));
    await mongoose.disconnect();
    console.log(JSON.stringify({ event: 'stopped' }));
  }
  for (const signal of ['SIGINT', 'SIGTERM']) process.once(signal, () => void shutdown());
}
start().catch(() => {
  console.error(
    JSON.stringify({
      event: 'startup_failed',
      detail: 'Check configuration and MongoDB replica set availability',
    }),
  );
  process.exit(1);
});
