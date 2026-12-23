import { z } from 'zod';
import { readFileSync } from 'node:fs';

const origin = z.url().refine((s) => new URL(s).origin === s && /^https?:/.test(s));
const options = z.object({
  NODE_ENV: z.enum(['development', 'production', 'test']).default('development'),
  HOST: z.enum(['127.0.0.1', '0.0.0.0']).default('127.0.0.1'),
  PORT: z.coerce.number().int().min(1).max(65535).default(4000),
  MONGODB_URI: z.string().optional(),
  OWNER_KEY_HASH: z
    .string()
    .regex(/^[a-f0-9]{64}$/)
    .optional(),
  WEB_ORIGIN: origin.optional(),
  API_ORIGIN: origin.optional(),
  TLS_CERT_FILE: z.string().optional(),
  TLS_KEY_FILE: z.string().optional(),
  SESSION_HOURS: z.coerce.number().int().min(1).max(576).default(168),
  RETENTION_DAYS: z.coerce.number().int().min(0).max(36500).default(0),
});
export function configuration(env: NodeJS.ProcessEnv, managed = false) {
  if (env.MONGO_URL && env.MONGODB_URI && env.MONGO_URL !== env.MONGODB_URI)
    throw Error('Conflicting database configuration');
  const c = options.parse({ ...env, MONGODB_URI: env.MONGODB_URI || env.MONGO_URL });
  const production = managed || c.NODE_ENV === 'production';
  const enabled = !!c.MONGODB_URI;
  const tls =
    c.TLS_CERT_FILE && c.TLS_KEY_FILE
      ? { cert: readFileSync(c.TLS_CERT_FILE), key: readFileSync(c.TLS_KEY_FILE) }
      : undefined;
  if (
    !!c.TLS_CERT_FILE !== !!c.TLS_KEY_FILE ||
    enabled !== !!c.OWNER_KEY_HASH ||
    (production && (!enabled || !c.API_ORIGIN))
  )
    throw Error('Incomplete configuration');
  if (!managed && (production || c.HOST !== '127.0.0.1') && !tls) throw Error('HTTPS required');
  const origins = [c.WEB_ORIGIN, c.API_ORIGIN].filter((s): s is string => !!s);
  if (
    origins.some(
      (s) => !s.startsWith('https://') && !/^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(s),
    ) ||
    (production && origins.some((s) => !s.startsWith('https://')))
  )
    throw Error('Invalid origins');
  if (enabled) {
    const uri = c.MONGODB_URI!;
    const remote = uri.startsWith('mongodb+srv://');
    if (
      !remote &&
      (production || !/^mongodb:\/\/(127\.0\.0\.1|localhost)(:\d+)?\/[\w-]+(\?|$)/.test(uri))
    )
      throw Error('Use Atlas or local replica set');
    const url = new URL(uri);
    if (!/^\/[\w-]+$/.test(url.pathname) || ['/admin', '/local', '/config'].includes(url.pathname))
      throw Error('Dedicated database required');
    if (
      remote &&
      (!url.username ||
        !url.password ||
        [...url.searchParams.keys()].some((k) => /^(tls|ssl|authMechanismProperties)/i.test(k)))
    )
      throw Error('Atlas credentials and verified TLS required');
  }
  return { ...c, tls, origins, enabled, managed };
}
export type Config = ReturnType<typeof configuration>;
