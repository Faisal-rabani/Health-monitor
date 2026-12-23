import type { Report } from './history';

export const insightVersion = 'local-knn/1.0.0';
type Point = { date: string; value: number };
const round = (v: number) => Math.round(v * 10) / 10;

// One model per metric. Compare local density to earlier leave-one-out distances.
// Limit training to 90 prior observations so lifetime reports stay cheap on phones.
function pattern(series: Point[], label: string, unit: string) {
  const points = series.slice(-91);
  if (points.length < 8) return;
  const target = points.pop()!;
  const neighbors = (p: Point) =>
    points
      .filter((other) => other !== p)
      .map((other) => ({ other, distance: Math.abs(p.value - other.value) }))
      .sort((a, b) => a.distance - b.distance || b.other.date.localeCompare(a.other.date))
      .slice(0, 3);
  const distance = (p: Point) => neighbors(p).reduce((sum, v) => sum + v.distance, 0) / 3;
  const gap = distance(target);
  const rank = points.filter((p) => distance(p) < gap).length;
  const nearest = neighbors(target);
  return {
    label,
    unit,
    target,
    training: points.length,
    rank,
    distinct: rank / points.length >= 0.9,
    neighbors: nearest.map((v) => v.other),
  };
}
function delta(now: number, prior: number | null | undefined, unit: string) {
  if (prior == null) return '';
  const change = round(now - prior);
  return change === 0
    ? ' Unchanged from the previous period.'
    : ' ' +
        Math.abs(change) +
        ' ' +
        unit +
        (change > 0 ? ' higher' : ' lower') +
        ' than the previous period.';
}
export function insights(report: Report) {
  const { days, current, previous, profile } = report;
  const span = 1 + (Date.parse(report.to) - Date.parse(report.from)) / 86400000;
  const title = span === 1 ? 'Daily' : span === 7 ? 'Weekly' : span === 30 ? '30-day' : 'Period';
  const summary: string[] = [];
  const models: NonNullable<ReturnType<typeof pattern>>[] = [];
  const suggestions: string[] = [];
  const coverage = days.length + ' of ' + span + ' days have wellness records.';
  if (!days.length)
    return {
      title,
      coverage,
      summary: ['No readings or journal entries in this period.'],
      models,
      suggestions,
    };
  const heart: Point[] = [],
    sleep: Point[] = [],
    steps: Point[] = [];
  for (const d of days) {
    if (d.heart !== null && d.count >= 10) heart.push({ date: d.date, value: d.heart });
    if (d.steps !== null) steps.push({ date: d.date, value: d.steps });
    if (d.minutes !== null) sleep.push({ date: d.date, value: d.minutes });
  }
  if (current.heart !== null)
    summary.push(
      'Mean daily heart rate was ' +
        current.heart +
        ' bpm across ' +
        days.filter((d) => d.heart !== null).length +
        ' recorded days.' +
        delta(current.heart, previous?.heart, 'bpm') +
        ' Timing and sample counts affect the comparison.',
    );
  if (current.sleep !== null)
    summary.push(
      'Sleep averaged ' +
        current.sleep +
        ' min over ' +
        sleep.length +
        ' recorded days.' +
        delta(current.sleep, previous?.sleep, 'min') +
        (current.sleepSpread !== null
          ? ' The longest and shortest totals differed by ' + current.sleepSpread + ' min.'
          : ' More days are needed to compare durations.'),
    );
  if (current.steps !== null)
    summary.push(
      'Steps averaged ' +
        current.steps +
        ' on ' +
        steps.length +
        ' recorded days.' +
        delta(current.steps, previous?.steps, 'steps'),
    );
  if (current.workouts) {
    const top = Object.entries(current.distribution).sort((a, b) => b[1] - a[1])[0]!;
    summary.push(
      'You logged ' +
        current.workouts +
        ' workouts totaling ' +
        current.workoutMinutes +
        ' min. Longest session was ' +
        current.longestWorkout +
        ' min. Most logged mode · ' +
        top[0] +
        ' (' +
        top[1] +
        ').' +
        delta(
          current.workoutMinutes,
          previous?.workouts ? previous.workoutMinutes : null,
          'logged min',
        ),
    );
  }
  for (const result of [
    pattern(heart, 'Mean heart rate', 'bpm'),
    pattern(sleep, 'Sleep', 'min'),
    pattern(steps, 'Steps', 'steps'),
  ])
    if (result) models.push(result);
  for (const [values, goal, unit] of [
    [steps, profile.stepGoal, 'steps'],
    [sleep, profile.sleepGoalMinutes, 'min of sleep'],
  ] as const) {
    if (values.length < 3) continue;
    const met = values.filter((p) => p.value >= goal).length;
    suggestions.push(
      'You reached ' +
        goal +
        ' ' +
        unit +
        ' on ' +
        met +
        ' of ' +
        values.length +
        ' recorded days. ' +
        (met * 2 >= values.length
          ? 'Consider keeping this goal for the next period.'
          : 'Check for missing records before reviewing this goal.'),
    );
  }
  if (days.length < span)
    suggestions.push('Missing dates are excluded. Check phone sync before comparing periods.');
  if (!summary.length) summary.push('No supported summary inputs for this period.');
  return { title, coverage, summary, models, suggestions };
}
export function insightLines(report: Report) {
  const result = insights(report);
  return [
    result.title + ' review · ' + result.coverage,
    ...result.summary,
    ...result.models.map(
      (m) =>
        m.label +
        ' on ' +
        m.target.date +
        ' was ' +
        m.target.value +
        ' ' +
        m.unit +
        '. ' +
        (m.distinct
          ? 'This value stood apart from your recent pattern.'
          : 'Similar values appear in your history.') +
        ' Three closest days · ' +
        m.neighbors.map((n) => n.date + ' (' + n.value + ')').join(', ') +
        '. Average distance exceeded ' +
        m.rank +
        ' of ' +
        m.training +
        ' historical comparisons.',
    ),
    ...(result.models.length
      ? []
      : [
          'Pattern detection needs eight days with sleep, steps or at least ten heart readings per day for the same metric.',
        ]),
    ...result.suggestions,
  ];
}
