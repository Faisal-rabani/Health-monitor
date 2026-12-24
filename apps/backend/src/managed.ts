// Vercel terminates HTTPS and owns the listener. Never call listen() here.
import { createServer } from 'node:http';
import { configuration } from './config';
import { createApi } from './server';

export function managedServer() {
  try {
    if (process.env.VERCEL_ENV === 'preview') throw Error('Preview disabled');
    const domain = process.env.VERCEL_PROJECT_PRODUCTION_URL;
    const config = configuration(
      {
        ...process.env,
        NODE_ENV: 'production',
        HOST: '127.0.0.1',
        PORT: '4000',
        TLS_CERT_FILE: undefined,
        TLS_KEY_FILE: undefined,
        // A stale manual value must not authorize a different Vercel project.
        API_ORIGIN: domain ? 'https://' + domain : process.env.API_ORIGIN,
      },
      true,
    );
    return createApi(config).http;
  } catch {
    // Never print validation inputs or database URLs in build/runtime logs.
    return createServer((_req, res) => {
      res.writeHead(503, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
      res.end('{"error":"configuration_unavailable"}');
    });
  }
}
