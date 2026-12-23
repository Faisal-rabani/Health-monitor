const { test } = require('node:test');
const assert = require('node:assert/strict');
const { history, shift, entry } = require('@watch/health-engine');
const { event } = require('@watch/validation');
const p = { timeZone: 'UTC', stepGoal: 10000, sleepGoalMinutes: 480 };
const day = '2025-03-10';
const sample = (n, fields) => ({ recordedAt: shift(day, n) + 'T01:00:00.000Z', ...fields });
test('calendar, missing days, prior period and daily counters', () => {
  const h = history({ ...p, timeZone: 'America/New_York' }, shift(day, -1), day);
  h.add(sample(-2, { kind: 'steps', steps: 200 }));
  h.add(sample(0, { kind: 'steps', steps: 300 }));
  h.add(sample(0, { kind: 'steps', steps: 0 }));
  const r = h.finish();
  assert.equal(r.current.steps, 0);
  assert.equal(r.previous.steps, 200);
  assert.equal(r.days[0].date, '2025-03-09');
  assert.equal(r.days.length, 1);
  assert.equal(r.days[0].recovery, null);
  assert.equal(r.days[0].sleep, null);
});
test('baseline excludes current day and absent contact, RR pairs stay in packet', () => {
  const h = history(p, day, day);
  for (let i = -7; i <= 0; i++)
    for (let j = 0; j < 10; j++)
      h.add(
        sample(i, {
          kind: 'heart',
          contact: 'detected',
          bpm: i ? 60 : 72,
          rrMs: [900, 920, 900, 920],
        }),
      );
  h.add(sample(0, { kind: 'heart', contact: 'absent', bpm: 99, rrMs: [] }));
  h.add(sample(0, { kind: 'sleep', minutes: 480 }));
  const d = h.finish().days[0];
  assert.equal(d.count, 10);
  assert.equal(d.baseline, 60);
  assert.equal(d.rmssd, 20);
  assert.equal(d.recovery, 94);
});
test('stage durations, interruption merging, sleep debt and efficiency', () => {
  const h = history(p, day, day);
  h.add(
    sample(0, {
      kind: 'sleep',
      minutes: 400,
      stages: ['light', 'awake', 'awake', 'rem'].map((stage) => ({ stage, minutes: 100 })),
    }),
  );
  const d = h.finish().days[0];
  assert.equal(d.nights[0].efficiency, 50);
  assert.equal(d.nights[0].interruptions, 1);
  assert.equal(d.minutes, 200);
  assert.equal(d.debt, 280);
  assert.equal(d.sleep, 42);
});
test('manual session, effort, sample bands and boundary exclusion', () => {
  const h = history(p, day, day),
    id = crypto.randomUUID();
  const workout = entry('workout', 'running', day + 'T02:00:00Z', 60, 5, '2000', id, id);
  h.add(event.parse(workout));
  for (const bpm of [99, 100, 120, 140, 160]) h.add(sample(0, { kind: 'heart', bpm, rrMs: [] }));
  h.add({ kind: 'heart', recordedAt: day + 'T02:00:00Z', bpm: 80, rrMs: [] });
  const r = h.finish();
  assert.equal(r.current.distance, 2000);
  assert.equal(r.days[0].strain, 50);
  assert.deepEqual(r.days[0].sessions[0].bands, [1, 1, 1, 1, 1]);
  const sleep = entry('sleep', 'running', day + 'T02:00:00Z', 60, 0, '', id, id);
  assert.equal(
    event.safeParse({ ...sleep, stages: [{ stage: 'deep', minutes: 60 }] }).success,
    false,
  );
  assert.throws(() => entry('workout', 'running', 'invalid', 5, 2, '', id, id));
});
test('goal streak breaks on gaps and correlation requires paired days', () => {
  const h = history(p, undefined, day);
  for (const i of [-7, -6, -5, -3, -2, -1, 0]) {
    h.add(sample(i, { kind: 'steps', steps: 10007 + i }));
    h.add(sample(i, { kind: 'sleep', minutes: 400 + i }));
  }
  const r = h.finish();
  assert.equal(r.current.longest, 4);
  assert.equal(r.current.correlation, 1);
  assert.equal(r.previous, null);
});
