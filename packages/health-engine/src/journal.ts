import type { Report } from './history';
import type { Observation } from '@watch/validation';
export function entry(
  kind: 'sleep' | 'workout',
  mode: Extract<Observation, { kind: 'workout' }>['mode'],
  end: string,
  minutes: number,
  effort: number,
  distance: string,
  id: string,
  deviceId: string,
): Observation {
  const finish = Date.parse(end);
  if (
    !Number.isFinite(finish) ||
    finish > Date.now() + 60000 ||
    !Number.isInteger(minutes) ||
    minutes < 1 ||
    minutes > 1440
  )
    throw Error('Check time and duration');
  const common = { id, deviceId, source: 'manual' as const };
  if (kind === 'sleep')
    return { ...common, kind, minutes, recordedAt: new Date(finish).toISOString() };
  if (
    !Number.isInteger(effort) ||
    effort < 1 ||
    effort > 10 ||
    (distance && (!Number.isFinite(Number(distance)) || Number(distance) < 0))
  )
    throw Error('Check effort or distance');
  return {
    ...common,
    kind,
    mode,
    seconds: minutes * 60,
    recordedAt: new Date(finish - minutes * 60000).toISOString(),
    effort,
    ...(distance.trim() ? { distanceM: Number(distance) } : {}),
  };
}
export const present = (v: number | null, unit = '') => (v === null ? '—' : v + unit);
export function comparisons(r: Report) {
  const a = r.current,
    b = r.previous;
  return (['heart', 'sleep', 'steps', 'workoutMinutes'] as const).map((key, i) => {
    const other = b?.[key] ?? null;
    const value = a[key];
    const diff =
      value !== null && other !== null && b?.days && a.days
        ? Math.round((value - other) * 10) / 10
        : null;
    return {
      label: ['Mean bpm', 'Sleep min/day', 'Steps/day', 'Workout min'][i]!,
      value: present(value),
      change: diff === null ? 'No comparison' : (diff > 0 ? '+' : '') + diff + ' vs prior',
    };
  });
}
export function highlights(r: Report) {
  const a = r.current;
  return [
    'Step record ' +
      present(a.bestSteps) +
      ' · Best goal streak ' +
      present(a.stepDays ? a.longest : null, ' days'),
    'Sleep duration range ' +
      present(a.sleepSpread, ' min') +
      ' · Sleep / steps correlation ' +
      present(a.correlation),
    a.workouts
      ? a.workouts +
        ' workouts · Longest ' +
        a.longestWorkout +
        ' min · Logged distance ' +
        present(a.distance, ' m')
      : 'No workouts logged',
    Object.entries(a.distribution)
      .map(([k, v]) => k + ' × ' + v)
      .join('  ·  '),
  ].filter(Boolean);
}
export const scores = ['recovery', 'strain', 'sleep', 'activity'] as const;
export function detail(d: Report['days'][number], zone: string) {
  const time = (iso: string) =>
    new Date(iso).toLocaleString('en-GB', {
      timeZone: zone,
      day: 'numeric',
      month: 'short',
      hour: '2-digit',
      minute: '2-digit',
    });
  return [
    d.count
      ? d.count +
        ' heart samples · ' +
        d.min +
        '–' +
        d.max +
        ' bpm · Mean ' +
        d.heart +
        ' · Last ' +
        time(d.latest!)
      : 'No heart samples',
    '14-day baseline ' +
      present(d.baseline, ' bpm') +
      ' · RR RMSSD ' +
      present(d.rmssd, ' ms') +
      ' · Oxygen ' +
      present(d.oxygen, '%'),
    'Steps ' +
      present(d.steps) +
      ' · Active ' +
      present(d.active, ' min') +
      ' · Distance ' +
      present(d.meters, ' m'),
    'Sleep ' + present(d.minutes, ' min') + ' · Goal shortfall ' + present(d.debt, ' min'),
    ...d.nights.map(
      (n) =>
        n.source +
        ' · ' +
        time(n.start) +
        ' – ' +
        time(n.recordedAt) +
        ' · ' +
        n.asleep +
        ' min asleep' +
        (n.stages
          ? ' · ' + n.efficiency + '% efficiency · ' + n.interruptions + ' interruptions'
          : ' · Stages unavailable'),
    ),
    ...d.sessions.map(
      (w) =>
        w.mode +
        ' · ' +
        w.source +
        ' · ' +
        time(w.recordedAt) +
        ' · ' +
        Math.round(w.seconds / 6) / 10 +
        ' min · Effort ' +
        present(w.effort ?? null, '/10') +
        ' · ' +
        present(w.distanceM ?? null, ' m') +
        ' · BPM band counts ' +
        w.bands.join(' / '),
    ),
  ];
}
export const guidance =
  'Daily estimates out of 100. Sleep and activity track sleep and step goals. Strain uses workout duration and effort. Recovery combines sleep and heart rate relative to your baseline. A dash means insufficient data. BPM bands start at 0, 100, 120, 140 and 160. Resting heart rate, stress, respiration and calories are unavailable. Personal wellness only.';
