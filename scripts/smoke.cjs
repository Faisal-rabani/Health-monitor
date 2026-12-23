const { spawn } = require('node:child_process');
const { once } = require('node:events');
const assert = require('node:assert/strict');

async function run() {
  const port = process.env.TEST_PORT || '43871';
  const env = { ...process.env, NODE_ENV: 'test', HOST: '127.0.0.1', PORT: port };
  for (const name of [
    'MONGODB_URI',
    'MONGO_URL',
    'API_ORIGIN',
    'WEB_ORIGIN',
    'OWNER_KEY_HASH',
    'TLS_KEY_FILE',
    'TLS_CERT_FILE',
    'SESSION_HOURS',
    'RETENTION_DAYS',
    'BACKUP_KEY',
  ])
    delete env[name];
  const child = spawn(process.execPath, ['apps/backend/dist/index.js'], {
    env,
    stdio: ['ignore', 'pipe', 'inherit'],
  });
  const deadline = setTimeout(() => child.kill(), 15000);
  try {
    const line = await Promise.race([once(child.stdout, 'data'), once(child, 'exit')]);
    assert.equal(JSON.parse(String(line[0])).event, 'listening');
    const url = 'http://127.0.0.1:' + port;
    const response = await fetch(url + '/healthz');
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), { status: 'ok', service: 'watch-monitor' });
    assert.equal((await fetch(url + '/v1/events')).status, 404);
    assert.equal((await fetch(url + '/readyz')).status, 503);
    console.log('Liveness passed. No measurement endpoint exposed.');
  } finally {
    clearTimeout(deadline);
    child.kill();
  }
}
run().catch((err) => {
  console.error(err);
  process.exitCode = 1;
});
