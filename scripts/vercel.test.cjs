const { test } = require('node:test');
const assert = require('node:assert/strict');
const { configuration } = require('../apps/backend/dist/config');
const { once } = require('node:events');
const fixture = new URL('mongodb+srv://database.invalid/monitor');
fixture.username = 'fixture';
fixture.password = require('node:crypto').randomUUID();
const env = {
  NODE_ENV: 'production',
  MONGO_URL: fixture.href,
  OWNER_KEY_HASH: 'a'.repeat(64),
  API_ORIGIN: 'https://api.example.invalid',
};

test('managed ingress preserves Atlas, hash and HTTPS guards without requiring WEB_ORIGIN', () => {
  assert.throws(() => configuration(env), /HTTPS required/);
  const config = configuration(env, true);
  assert.equal(config.tls, undefined);
  assert.deepEqual(config.origins, [env.API_ORIGIN]);
  for (const patch of [
    { OWNER_KEY_HASH: undefined },
    { MONGO_URL: undefined },
    { MONGO_URL: 'mongodb://localhost/dev' },
    { MONGO_URL: env.MONGO_URL + '?tls=false' },
    { API_ORIGIN: 'http://localhost' },
    { WEB_ORIGIN: 'http://localhost' },
  ]) {
    assert.throws(() => configuration({ ...env, ...patch }, true));
  }
});
for (const directory of ['..', '../apps/backend']) {
  test('Vercel server, preview guard and Android origins in ' + directory, async () => {
    const file = require.resolve(directory + '/api/server.js');
    const settings = require(directory + '/vercel.json');
    assert.equal(settings.rewrites[0].destination, '/api/server');
    assert.equal(settings.buildCommand, 'npm run build');
    assert.equal(require(directory + '/package.json').engines.node, '24.x');
    for (const [preview, domain, manual] of [
      [true, 'api.example.invalid', ''],
      [false, 'api.example.invalid', ''],
      [false, 'api.example.invalid', 'https://other.invalid'],
      [false, undefined, env.API_ORIGIN],
    ]) {
      const before = process.env;
      let server;
      try {
        process.env = {
          ...env,
          VERCEL_ENV: preview ? 'preview' : 'production',
          API_ORIGIN: manual,
          VERCEL_PROJECT_PRODUCTION_URL: domain,
        };
        delete require.cache[file];
        server = require(file);
        assert.equal(server.listening, false);
        server.listen(0, '127.0.0.1');
        await once(server, 'listening');
        const base = 'http://127.0.0.1:' + server.address().port;
        const response = await fetch(base + '/healthz');
        assert.equal(response.status, preview ? 503 : 200);
        assert.ok(!(await response.text()).includes(fixture.password));
        if (!preview) {
          assert.equal(
            (await fetch(base + '/healthz', { headers: { Origin: 'https://api.example.invalid' } }))
              .status,
            200,
          );
          assert.equal(
            (await fetch(base + '/healthz', { headers: { Origin: 'https://other.invalid' } }))
              .status,
            403,
          );
        }
      } finally {
        process.env = before;
        server?.close();
      }
    }
  });
}
