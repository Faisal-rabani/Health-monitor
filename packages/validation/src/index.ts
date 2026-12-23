import { z } from 'zod';
import type { HeartRateEvent } from '@watch/shared-types';

// Opaque local UUIDs only. No Bluetooth addresses or demonstration samples.
export const heartRateEvent = z.strictObject({
  id: z.uuid(),
  deviceId: z.uuid(),
  recordedAt: z.iso.datetime(),
  source: z.literal('measured'),
  bpm: z.int().positive().max(65535),
  contact: z.enum(['unknown', 'detected', 'absent']),
  rrMs: z
    .array(
      z
        .number()
        .positive()
        .max((65535 * 1000) / 1024),
    )
    .max(256),
  energyKj: z.int().min(0).max(65535).optional(),
}) satisfies z.ZodType<HeartRateEvent>;

// Phase 4 uses an explicit allowlist. The phone only emits heart and battery.
const identity = {
  id: z.uuid(),
  deviceId: z.uuid(),
  recordedAt: z.iso.datetime({ precision: 3 }),
  source: z.literal('measured'),
};
export const modes = [
  'walking',
  'running',
  'cycling',
  'hiking',
  'climbing',
  'spinning',
  'yoga',
  'fitness',
] as const;
export const event = z.discriminatedUnion('kind', [
  heartRateEvent.extend({ ...identity, kind: z.literal('heart') }),
  z.strictObject({ ...identity, kind: z.literal('battery'), battery: z.int().min(0).max(100) }),
  z.strictObject({
    ...identity,
    kind: z.literal('oxygen'),
    percent: z.number().positive().max(100),
  }),
  z.strictObject({ ...identity, kind: z.literal('steps'), steps: z.int().nonnegative() }),
  z.strictObject({
    ...identity,
    kind: z.literal('activity'),
    activeMinutes: z.int().min(0).max(1440),
    distanceM: z.number().nonnegative().optional(),
  }),
  z
    .strictObject({
      ...identity,
      kind: z.literal('sleep'),
      source: z.enum(['manual', 'measured']),
      minutes: z.int().positive().max(1440),
      stages: z
        .array(
          z.strictObject({
            stage: z.enum(['light', 'deep', 'rem', 'awake']),
            minutes: z.int().positive(),
          }),
        )
        .min(1)
        .max(512)
        .optional(),
    })
    .refine(
      (p) =>
        !p.stages ||
        (p.source === 'measured' && p.stages.reduce((sum, s) => sum + s.minutes, 0) === p.minutes),
    ),
  z.strictObject({
    ...identity,
    kind: z.literal('workout'),
    source: z.enum(['manual', 'measured']),
    mode: z.enum(modes),
    effort: z.int().min(1).max(10).optional(),
    seconds: z.int().positive().max(86400),
    distanceM: z.number().nonnegative().optional(),
  }),
]);
export type Observation = z.infer<typeof event>;
export const batch = z
  .strictObject({ epoch: z.uuid(), events: z.array(event).min(1).max(100) })
  .refine((b) => new Set(b.events.map((e) => e.id)).size === b.events.length);
export const receipt = z.strictObject({
  epoch: z.uuid(),
  ack: z.array(z.uuid()).max(100),
  revision: z.int().nonnegative(),
});
export const signIn = z.strictObject({ key: z.string().regex(/^[A-Za-z0-9_-]{43}$/) });
export const credentials = z.strictObject({
  token: z.string().regex(/^[A-Za-z0-9_-]{43}$/),
  expiresAt: z.iso.datetime(),
  epoch: z.uuid(),
});
export const page = z.strictObject({
  epoch: z.uuid(),
  revision: z.int().nonnegative(),
  events: z.array(event),
  next: z.string().nullable(),
});
export const profile = z.strictObject({
  timeZone: z
    .string()
    .trim()
    .min(1)
    .max(80)
    .refine((v) => {
      try {
        new Intl.DateTimeFormat('en', { timeZone: v });
        return true;
      } catch {
        return false;
      }
    }),
  stepGoal: z.int().min(1).max(200000),
  sleepGoalMinutes: z.int().min(60).max(1440),
});
export const device = z.strictObject({
  deviceId: z.uuid(),
  model: z.enum(['Icon Buzz', 'Other']),
  capabilities: z
    .array(z.enum(['heart', 'battery', 'oxygen', 'steps', 'activity', 'sleep', 'workout']))
    .max(7),
  settings: z.strictObject({ autoReconnect: z.boolean().optional() }),
});
export type Profile = z.infer<typeof profile>;
export type RegisteredDevice = z.infer<typeof device>;
export const filters = z
  .strictObject({
    from: z.iso.datetime().optional(),
    to: z.iso.datetime().optional(),
    deviceId: z.uuid().optional(),
    kind: z
      .enum(['heart', 'battery', 'oxygen', 'steps', 'activity', 'sleep', 'workout'])
      .optional(),
    cursor: z
      .string()
      .regex(/^[1-9][0-9]{0,14}$/)
      .optional(),
    limit: z.coerce.number().int().min(1).max(200).default(50),
  })
  .refine((f) => !f.from || !f.to || Date.parse(f.from) < Date.parse(f.to));
