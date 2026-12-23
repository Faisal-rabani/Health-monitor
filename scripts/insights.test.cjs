const { test } = require('node:test');
const assert = require('node:assert/strict');
const { history, insights, insightLines, shift } = require('@watch/health-engine');
const end = '2026-06-01',
  profile = { timeZone: 'UTC', stepGoal: 2000, sleepGoalMinutes: 480 };
function fixture(n = 30) {
  const h = history(profile, shift(end, 1 - n), end);
  return {
    add: (i, event) =>
      h.add({
        recordedAt: shift(end, i) + 'T08:00:00.000Z',
        id: 'secret-id',
        deviceId: 'test-device',
        ...event,
      }),
    report: h.finish,
  };
}
test('insights leave missing days empty and preserve true zero', () => {
  const f = fixture(1);
  const empty = insights(f.report());
  assert.equal(empty.models.length, 0);
  assert.equal(empty.suggestions.length, 0);
  assert.equal(empty.title, 'Daily');
  assert.match(empty.summary[0], /No readings/);
  f.add(0, { kind: 'steps', steps: 0 });
  assert.match(insightLines(f.report()).join(' '), /averaged 0/);
});
test('nearest neighbors use only previous days, reject sparse signals and distinguish ties', () => {
  for (const value of [100, 7000]) {
    const f = fixture();
    for (let i = -7; i <= 0; i++) {
      f.add(i, { kind: 'steps', steps: i ? 100 : value });
      f.add(i, { kind: 'heart', bpm: 60, contact: 'unknown', rrMs: [] });
    }
    const r = f.report(),
      model = insights(r).models[0];
    assert.equal(insights(r).models.length, 1);
    assert.equal(model.distinct, value === 7000);
    assert.equal(model.training, 7);
    assert.equal(model.neighbors.length, 3);
    assert.ok(model.neighbors.every((v) => v.date < end));
    assert.deepEqual(insightLines(r), insightLines(r));
  }
});
test('weekly coverage, comparison, sleep range and workout facts are grounded', () => {
  const f = fixture(7);
  f.add(-8, { kind: 'sleep', minutes: 400 });
  for (const i of [-5, -2, 0]) f.add(i, { kind: 'sleep', minutes: 450 + i * 3 });
  f.add(0, { kind: 'workout', mode: 'walking', seconds: 1200, source: 'manual' });
  const r = f.report(),
    text = insightLines(r).join(' ');
  assert.match(text, /Weekly review · 3 of 7/);
  assert.match(text, /43 min higher/);
  assert.match(text, /differed by 15 min/);
  assert.match(text, /20 min/);
  assert.match(text, /0 of 3/);
  assert.doesNotMatch(text, /secret-id|test-device|undefined|NaN/);
  assert.equal(insights(r).models.length, 0);
});
test('training window is bounded and previous period is excluded', () => {
  const f = fixture(100);
  for (let i = -120; i <= 0; i++) f.add(i, { kind: 'sleep', minutes: 400 + i });
  const [model] = insights(f.report()).models;
  assert.equal(model.training, 90);
  assert.equal(model.target.value, 400);
  assert.deepEqual(
    model.neighbors.map((v) => v.value),
    [399, 398, 397],
  );
});
