import type { Observation, Profile } from '@watch/validation';
const dayMs = 86400000;
export const shift = (day: string, n: number) =>
  new Date(Date.parse(day) + n * dayMs).toISOString().slice(0, 10);
const round = (v: number) => Math.round(v * 10) / 10;
const avg = (xs: number[]) => (xs.length ? round(xs.reduce((a, b) => a + b, 0) / xs.length) : null);
const numbers = (xs: (number | null)[]) => xs.filter((x): x is number => x !== null);
const score = (v: number) => Math.round(Math.min(100, Math.max(0, v)));
export function calendar(zone: string) {
  const fmt = new Intl.DateTimeFormat('sv-SE', {
    timeZone: zone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  });
  return (date: string) => fmt.format(new Date(date));
}
type Workout = Extract<Observation, { kind: 'workout' }> & { bands: number[]; end: number };
type Sleep = Extract<Observation, { kind: 'sleep' }> & {
  asleep: number;
  start: string;
  efficiency: number | null;
  interruptions: number | null;
};
function bucket(date: string) {
  return {
    date,
    steps: null as number | null,
    active: null as number | null,
    meters: null as number | null,
    count: 0,
    total: 0,
    min: Infinity,
    max: 0,
    oxygen: null as number | null,
    latest: null as string | null,
    rrSquares: 0,
    pairs: 0,
    sessions: [] as Workout[],
    nights: [] as Sleep[],
  };
}
type Bucket = ReturnType<typeof bucket>;
function daily(d: Bucket, p: Profile, baseline: number | null) {
  const { total, rrSquares, pairs, min, max, ...fields } = d;
  const heart = d.count ? round(total / d.count) : null;
  const minutes = d.nights.length ? d.nights.reduce((a, s) => a + s.asleep, 0) : null;
  const sleep = minutes === null ? null : score((minutes / p.sleepGoalMinutes) * 100);
  const activity =
    d.steps === null ? null : Math.min(100, Math.floor((d.steps / p.stepGoal) * 100));
  const duration = d.sessions.reduce((a, w) => a + w.seconds, 0);
  const strain =
    d.sessions.length && d.sessions.every((w) => w.effort !== undefined)
      ? score(d.sessions.reduce((a, w) => a + w.seconds * w.effort!, 0) / 360)
      : null;
  const recovery =
    sleep !== null && baseline !== null && heart !== null && d.count >= 10
      ? score(sleep * 0.7 + 30 * Math.max(0, 1 - Math.abs(heart - baseline) / baseline))
      : null;
  return {
    ...fields,
    heart,
    min: d.count ? min : null,
    max: d.count ? max : null,
    baseline,
    rmssd: pairs >= 30 ? round(Math.sqrt(rrSquares / pairs)) : null,
    minutes,
    debt: minutes === null ? null : Math.max(0, p.sleepGoalMinutes - minutes),
    workoutMinutes: round(duration / 60),
    sleep,
    activity,
    strain,
    recovery,
  };
}
type Daily = ReturnType<typeof daily>;
function summarize(days: Daily[]) {
  const steps = numbers(days.map((d) => d.steps)),
    sleep = numbers(days.map((d) => d.minutes));
  const workouts = days.flatMap((d) => d.sessions);
  const distribution: Record<string, number> = {};
  for (const w of workouts) distribution[w.mode] = (distribution[w.mode] ?? 0) + 1;
  let streak = 0,
    longest = 0,
    prior = '';
  for (const d of days) {
    streak =
      d.activity === 100 && d.steps !== null && d.steps >= 1
        ? prior && shift(prior, 1) === d.date
          ? streak + 1
          : 1
        : 0;
    prior = d.date;
    longest = Math.max(streak, longest);
  }
  const pairs = days.filter((d) => d.steps !== null && d.minutes !== null);
  let correlation = null;
  if (pairs.length >= 7) {
    const x = pairs.reduce((a, d) => a + d.steps!, 0) / pairs.length,
      y = pairs.reduce((a, d) => a + d.minutes!, 0) / pairs.length;
    let xy = 0,
      xx = 0,
      yy = 0;
    for (const d of pairs) {
      const a = d.steps! - x,
        b = d.minutes! - y;
      xy += a * b;
      xx += a * a;
      yy += b * b;
    }
    if (xx && yy) correlation = Math.round((xy / Math.sqrt(xx * yy)) * 100) / 100;
  }
  return {
    days: days.length,
    steps: avg(steps),
    sleep: avg(sleep),
    heart: avg(numbers(days.map((d) => d.heart))),
    sleepDays: sleep.length,
    stepDays: steps.length,
    workouts: workouts.length,
    distribution,
    longest,
    correlation,
    sleepSpread: sleep.length >= 2 ? round(Math.max(...sleep) - Math.min(...sleep)) : null,
    bestSteps: steps.length ? Math.max(...steps) : null,
    longestWorkout: workouts.length
      ? round(workouts.reduce((a, w) => Math.max(a, w.seconds), 0) / 60)
      : null,
    workoutMinutes: round(workouts.reduce((a, w) => a + w.seconds, 0) / 60),
    distance: workouts.some((w) => w.distanceM !== undefined)
      ? round(workouts.reduce((a, w) => a + (w.distanceM ?? 0), 0))
      : null,
  };
}
// Consume a unique, ascending stream. Heart samples are folded immediately.
export function history(profile: Profile, from: string | undefined, to: string) {
  const key = calendar(profile.timeZone);
  const buckets = new Map<string, Bucket>();
  const length = from ? 1 + (Date.parse(to) - Date.parse(from)) / dayMs : null;
  const compare = from && length ? shift(from, -length) : undefined;
  let active: Workout[] = [];
  function add(e: Observation) {
    if (e.kind === 'battery' || (e.kind === 'heart' && e.contact === 'absent')) return;
    const date = key(e.recordedAt),
      time = Date.parse(e.recordedAt);
    if (e.kind === 'heart') {
      active = active.filter((w) => w.end > time);
      for (const w of active) {
        const band = e.bpm < 100 ? 0 : e.bpm < 120 ? 1 : e.bpm < 140 ? 2 : e.bpm < 160 ? 3 : 4;
        w.bands[band] = w.bands[band]! + 1;
      }
    }
    if (date > to) return;
    const d = buckets.get(date) ?? bucket(date);
    buckets.set(date, d);
    switch (e.kind) {
      case 'heart':
        d.count++;
        d.total += e.bpm;
        d.min = Math.min(d.min, e.bpm);
        d.max = Math.max(d.max, e.bpm);
        d.latest = e.recordedAt;
        if (e.contact === 'detected')
          for (let i = 1; i < e.rrMs.length; i++) {
            d.rrSquares += (e.rrMs[i]! - e.rrMs[i - 1]!) ** 2;
            d.pairs++;
          }
        break;
      case 'oxygen':
        d.oxygen = e.percent;
        break;
      case 'steps':
        d.steps = e.steps;
        break;
      case 'activity':
        d.active = e.activeMinutes;
        d.meters = e.distanceM ?? null;
        break;
      case 'workout': {
        const w = { ...e, bands: [0, 0, 0, 0, 0], end: time + e.seconds * 1000 };
        d.sessions.push(w);
        active.push(w);
        break;
      }
      case 'sleep': {
        const awake = e.stages?.reduce((a, s) => a + (s.stage === 'awake' ? s.minutes : 0), 0) ?? 0;
        const asleep = e.minutes - awake;
        const stages = e.stages;
        const first = stages?.findIndex((s) => s.stage !== 'awake') ?? -1;
        let interruptions = 0;
        if (stages)
          for (let i = first + 1; i < stages.length - 1; i++)
            if (first >= 0 && stages[i]!.stage === 'awake' && stages[i + 1]!.stage !== 'awake')
              interruptions++;
        d.nights.push({
          ...e,
          asleep,
          start: new Date(time - e.minutes * 60000).toISOString(),
          efficiency: stages ? round((100 * asleep) / e.minutes) : null,
          interruptions: stages ? interruptions : null,
        });
        break;
      }
    }
  }
  function finish() {
    const days: Daily[] = [],
      previous: Daily[] = [];
    for (const date of [...buckets.keys()].sort()) {
      if (compare && date < compare) continue;
      const reference: number[] = [];
      for (let n = 1; n <= 14; n++) {
        const prior = buckets.get(shift(date, -n));
        if (prior && prior.count >= 10) reference.push(prior.total / prior.count);
      }
      const d = daily(buckets.get(date)!, profile, reference.length >= 7 ? avg(reference) : null);
      if (from && date < from) previous.push(d);
      else days.push(d);
    }
    return {
      algorithm: 'wellness/1.0.0',
      profile,
      from: from ?? days[0]?.date ?? to,
      to,
      days,
      current: summarize(days),
      previous: compare ? summarize(previous) : null,
    };
  }
  return {
    add,
    finish,
    scanFrom: compare ? shift(compare, -16) : undefined,
    scanUntil: shift(to, 3),
  };
}
export type Report = ReturnType<ReturnType<typeof history>['finish']>;
