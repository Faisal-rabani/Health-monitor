// Only addresses an isolated test replica set on loopback. Never consumes a configured health DB.
const { spawn, spawnSync } = require('node:child_process');
const { once } = require('node:events');
const { mkdtempDisposableSync, existsSync } = require('node:fs');
const { tmpdir } = require('node:os');
const path = require('node:path');
const net = require('node:net');
const { randomBytes, createHash, randomUUID } = require('node:crypto');
const { setTimeout: delay } = require('node:timers/promises');
const {
  mongo: { MongoClient },
} = require('mongoose');
const { io } = require('socket.io-client');
const assert = require('node:assert/strict');

async function port() {
  const s = net.createServer().listen(0, '127.0.0.1');
  await once(s, 'listening');
  const n = s.address().port;
  await new Promise((resolve) => s.close(resolve));
  return n;
}
async function stop(proc) {
  if (!proc || proc.exitCode !== null || proc.signalCode) return;
  const done = once(proc, 'exit');
  proc.kill();
  await done;
}
async function run() {
  const dir = mkdtempDisposableSync(path.join(tmpdir(), 'watch-test-'));
  const dbPort = await port(),
    httpPort = await port();
  const addr = '127.0.0.1:' + dbPort;
  const db = spawn(
    'mongod',
    [
      '--dbpath',
      dir.path,
      '--bind_ip',
      '127.0.0.1',
      '--port',
      String(dbPort),
      '--replSet',
      'wmtest',
      '--oplogSize',
      '64',
      '--wiredTigerCacheSizeGB',
      '0.25',
      '--logpath',
      path.join(dir.path, 'test.log'),
    ],
    { stdio: 'ignore' },
  );
  let dbError = false;
  db.on('error', () => {
    dbError = true;
  });
  let direct, api, socket, unauthorized;
  try {
    const uri = 'mongodb://' + addr + '/phase4';
    direct = new MongoClient(uri + '?directConnection=true', { serverSelectionTimeoutMS: 18000 });
    await direct.connect();
    assert.equal(dbError, false);
    const admin = direct.db('admin');
    const options = await admin.command({ getCmdLineOpts: 1 });
    assert.equal(path.resolve(options.parsed.storage.dbPath), path.resolve(dir.path));
    await admin.command({ replSetInitiate: { _id: 'wmtest', members: [{ _id: 0, host: addr }] } });
    for (let n = 0; n < 100; n++) {
      if ((await admin.command({ hello: 1 })).isWritablePrimary) break;
      await delay(150);
    }
    const key = randomBytes(32).toString('base64url');
    const env = {
      ...process.env,
      NODE_ENV: 'test',
      HOST: '127.0.0.1',
      PORT: String(httpPort),
      MONGODB_URI: uri + '?replicaSet=wmtest',
      OWNER_KEY_HASH: createHash('sha256').update(key).digest('hex'),
      WEB_ORIGIN: 'http://localhost:3000',
      RETENTION_DAYS: '3',
      SESSION_HOURS: '1',
    };
    for (const k of ['MONGO_URL', 'TLS_CERT_FILE', 'TLS_KEY_FILE', 'API_ORIGIN', 'BACKUP_KEY'])
      delete env[k];
    const tlsTest = process.argv.includes('--tls');
    if (tlsTest) {
      const tls = require('node:tls');
      const cert = path.join(dir.path, 'test.pem');
      const keyFile = path.join(dir.path, 'test.key');
      const openssl =
        process.platform === 'win32' ? 'C:/Program Files/Git/usr/bin/openssl.exe' : 'openssl';
      const made = spawnSync(
        openssl,
        [
          'req',
          '-x509',
          '-newkey',
          'rsa:2048',
          '-noenc',
          '-keyout',
          keyFile,
          '-out',
          cert,
          '-days',
          '1',
          '-subj',
          '/CN=127.0.0.1',
          '-addext',
          'subjectAltName=IP:127.0.0.1',
        ],
        { stdio: 'ignore' },
      );
      assert.equal(made.status, 0, 'Local TLS certificate creation failed');
      tls.setDefaultCACertificates([require('node:fs').readFileSync(cert, 'utf8')]);
      env.TLS_CERT_FILE = cert;
      env.TLS_KEY_FILE = keyFile;
    }
    const logs = [];
    api = spawn(process.execPath, ['apps/backend/dist/index.js'], {
      env,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    api.stdout.on('data', (b) => logs.push(String(b)));
    api.stderr.on('data', (b) => logs.push(String(b)));
    const url = (tlsTest ? 'https' : 'http') + '://127.0.0.1:' + httpPort;
    let token = '';
    async function call(method, route, body, expected = 200, extra = {}) {
      const reply = await fetch(url + '/v1/' + route, {
        method,
        headers: {
          'Content-Type': 'application/json',
          ...(token ? { authorization: 'Bearer ' + token } : {}),
          ...extra,
        },
        body: body ? JSON.stringify(body) : undefined,
        signal: AbortSignal.timeout(15000),
      });
      const data = reply.headers.get('content-type')?.includes('json') ? await reply.json() : {};
      assert.equal(reply.headers.get('cache-control'), 'no-store');
      assert.equal(reply.headers.get('x-frame-options'), 'DENY');
      assert.ok(reply.headers.get('content-security-policy').includes("default-src 'none'"));
      if (tlsTest) assert.ok(reply.headers.has('strict-transport-security'));
      if (expected === 429) assert.ok(Number(reply.headers.get('retry-after')) > 0);
      assert.equal(
        reply.status,
        expected,
        method + ' ' + route + ' returned ' + reply.status + ' ' + (data.error ?? ''),
      );
      return data;
    }
    for (let n = 0; n < 100; n++) {
      if (api.exitCode !== null) throw Error('API startup failed');
      if (
        await fetch(url + '/readyz').then(
          (r) => r.ok,
          () => false,
        )
      )
        break;
      await delay(200);
    }
    await call('GET', 'events', null, 401);
    await call('GET', 'analytics', null, 401);
    await call('POST', 'session', { key: 'x' }, 401);
    await call('POST', 'session', { key }, 403, { origin: 'https://untrusted.invalid' });
    const auth = await call('POST', 'session', { key }, 201);
    token = auth.token;
    const epoch = auth.epoch;
    assert.ok(epoch && token);
    const open = (t) =>
      io(url, {
        transports: ['websocket'],
        auth: { token: t },
        reconnection: false,
        timeout: 3000,
      });
    const wait = (s, event) => once(s, event, { signal: AbortSignal.timeout(6000) });
    unauthorized = open('invalid');
    await wait(unauthorized, 'connect_error');
    socket = open(token);
    await wait(socket, 'connect');
    console.log('PASS owner login, origins, HTTP and WebSocket guards');
    const deviceId = randomUUID();
    const event = (n, bpm) => ({
      kind: 'heart',
      id: randomUUID(),
      deviceId,
      source: 'measured',
      recordedAt: new Date(Date.UTC(2026, 0, 1, 0, n)).toISOString(),
      bpm,
      contact: 'detected',
      rrMs: [880],
    });
    const a = event(1, 66),
      b = event(2, 70),
      c = { ...event(3, 90), contact: 'absent' };
    const battery = {
      id: randomUUID(),
      deviceId,
      recordedAt: c.recordedAt,
      kind: 'battery',
      source: 'measured',
      battery: 0,
    };
    const post = (events, status = 200) => call('POST', 'sync', { epoch, events }, status);
    for (const change of [
      { source: 'demo' },
      { hex: '01' },
      { bpm: 0 },
      { deviceId: 'not-a-uuid' },
    ])
      await post([{ ...a, ...change }], 422);
    await post([a, a], 422);
    const changed = wait(socket, 'changed');
    const first = await post([a, b, c, battery]);
    assert.deepEqual(first.ack, [a.id, b.id, c.id, battery.id]);
    assert.deepEqual((await changed)[0], { revision: 4 });
    assert.deepEqual(await post([a, b, c, battery]), first);
    await post([event(4, 80), { ...a, bpm: 75 }], 409);
    const d = event(5, 74);
    const results = await Promise.all([post([d]), post([d])]);
    assert.deepEqual(results[0], results[1]);
    const head = await call('GET', 'events?limit=2');
    const tail = await call('GET', 'events?cursor=' + head.next);
    assert.deepEqual(
      [...head.events, ...tail.events].map((e) => e.id),
      [d.id, battery.id, c.id, b.id, a.id],
    );
    assert.equal(tail.next, null);
    const stats = (await call('GET', 'summary')).heart;
    assert.deepEqual([stats.count, stats.min, stats.mean, stats.max], [3, 66, 70, 74]);
    assert.equal(
      (await call('GET', 'events?from=' + b.recordedAt + '&to=' + c.recordedAt)).events.length,
      1,
    );
    await call('GET', 'events?limit=9999', null, 422);
    const state = await call('GET', 'state');
    assert.equal(state.devices.length, 1);
    await call('PUT', 'profile', { epoch, profile: { ...state.profile, stepGoal: 8500 } });
    await call('PUT', 'devices', { epoch, device: { ...state.devices[0], model: 'Icon Buzz' } });
    const exported = await call('GET', 'export');
    assert.equal(exported.profile.stepGoal, 8500);
    assert.equal(exported.devices[0].model, 'Icon Buzz');
    assert.equal(exported.events.length, 5);
    assert.ok(
      (await direct.db().collection('observations').indexes()).some(
        (i) => i.expireAfterSeconds === 0,
      ),
    );
    console.log(
      'PASS validation, commit notifications, retries, conflicts, pagination, summary, settings, indexes and export',
    );
    const file = path.join(dir.path, 'archive.wmbackup');
    const backupEnv = { ...env, BACKUP_KEY: randomBytes(32).toString('hex') };
    function maintenance(mode, settings, expect) {
      const r = spawnSync(process.execPath, ['apps/backend/dist/backup.js', mode, file], {
        env: settings,
        timeout: 35000,
      });
      assert.equal(r.status, expect, mode + ' failed');
    }
    maintenance('backup', backupEnv, 0);
    assert.ok(existsSync(file));
    const restoreEnv = { ...backupEnv, MONGODB_URI: uri + '_recovery?replicaSet=wmtest' };
    maintenance('restore', { ...restoreEnv, BACKUP_KEY: randomBytes(32).toString('hex') }, 1);
    maintenance('restore', restoreEnv, 0);
    maintenance('restore', restoreEnv, 1);
    const recovery = direct.db('phase4_recovery');
    assert.equal(await recovery.collection('observations').countDocuments(), 5);
    assert.equal(await recovery.collection('sessions').countDocuments(), 0);
    assert.equal((await recovery.collection('owner').findOne()).profile.stepGoal, 8500);
    console.log(
      'PASS encrypted backup, wrong-key rejection, clean restore and overwrite protection',
    );
    // Retry the same synthetic event after a lost acknowledgement.
    const replay={...event(1,73),recordedAt:'2025-09-01T00:00:00.000Z'};
    assert.deepEqual(await post([replay]),await post([replay]));
    assert.equal((await call('GET','events')).events.length,6);
    const manual = { deviceId, source: 'manual', recordedAt: a.recordedAt };
    await post([
      { ...manual, id: randomUUID(), kind: 'workout', mode: 'walking', seconds: 600, effort: 3 },
      { ...manual, id: randomUUID(), kind: 'sleep', minutes: 420 },
    ]);
    const report = await call('GET', 'analytics?from=2026-01-01&to=2026-01-01');
    assert.equal(report.current.sleep, 420);
    assert.equal(report.current.workoutMinutes, 10);
    assert.deepEqual(report.days[0].sessions[0].bands, [3, 0, 0, 0, 0]);
    await call('GET', 'analytics?from=2026-02-01&to=2026-01-01', null, 422);
    await call('GET', 'analytics?from=1900-01-01&to=2026-01-01', null, 422);
    console.log('PASS private analytics, manual journal and simultaneous workout samples');
    console.log('PASS API lost-ack replay with one committed observation');
    const second = await call('POST', 'session', { key }, 201);
    await direct
      .db()
      .collection('sessions')
      .updateOne(
        { _id: createHash('sha256').update(second.token).digest('hex') },
        { $set: { expiresAt: new Date(0) } },
      );
    await call('GET', 'events', null, 401, { authorization: 'Bearer ' + second.token });
    await call('DELETE', 'data', { epoch, confirm: 'no' }, 422);
    const closed = wait(socket, 'disconnect');
    await call('DELETE', 'session', null, 204);
    await closed;
    await call('GET', 'state', null, 401);
    token = (await call('POST', 'session', { key }, 201)).token;
    const another = await call('POST', 'session', { key }, 201);
    await call('DELETE', 'sessions', { confirm: 'cancel' }, 422);
    await call('DELETE', 'sessions', { confirm: 'SIGN OUT EVERYWHERE' }, 204);
    await call('GET', 'state', null, 401);
    await call('GET', 'state', null, 401, { authorization: 'Bearer ' + another.token });
    token = (await call('POST', 'session', { key }, 201)).token;
    assert.equal((await call('GET', 'state')).epoch, epoch);
    console.log('PASS response headers, range validation and revocation across sessions');
    await call('DELETE', 'data', { epoch, confirm: 'DELETE ALL SERVER DATA' }, 204);
    await call('GET', 'state', null, 401);
    token = (await call('POST', 'session', { key }, 201)).token;
    await post([a], 409);
    assert.equal((await call('GET', 'events')).events.length, 0);
    assert.ok(![token, key, auth.token, deviceId].some((s) => logs.join('').includes(s)));
    for (let n = 0; n < 8; n++) await call('POST', 'session', { key: 'wrong' }, 401);
    await call('POST', 'session', { key: 'wrong' }, 429);
    console.log(
      'PASS expiry, rate limit, revocation, deletion, stale queue rejection and log privacy',
    );
  } finally {
    socket?.disconnect();
    unauthorized?.disconnect();
    await stop(api);
    await direct?.close();
    if (db.pid) await stop(db);
    dir.remove();
  }
}
module.exports = run;
if (require.main === module)
  run().catch((err) => {
    console.error(err.message);
    process.exitCode = 1;
  });
