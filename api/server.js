// Vercel terminates HTTPS and owns the listener. Never call listen() here.
const { createServer } = require('node:http');
const { configuration } = require('../apps/backend/dist/config');
const { createApi } = require('../apps/backend/dist/server');

function managedServer() {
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
        API_ORIGIN: process.env.API_ORIGIN || (domain ? 'https://' + domain : undefined),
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

module.exports = managedServer();
