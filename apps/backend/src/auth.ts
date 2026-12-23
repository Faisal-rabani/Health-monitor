import { randomBytes, createHash, timingSafeEqual } from 'node:crypto';
import type { RequestHandler } from 'express';
import type { Server } from 'socket.io';
import { signIn } from '@watch/validation';
import type { Config } from './config';
import { Fault, Session, owner } from './models';

const digest = (s: string) => createHash('sha256').update(s).digest('hex');
export function auth(config: Config, io: Server) {
  const issuer = digest(config.OWNER_KEY_HASH!);
  const failures = new Map<string, { until: number; count: number }>();
  async function lookup(token: unknown) {
    if (typeof token !== 'string' || !/^[\w-]{43}$/.test(token)) return null;
    return Session.findOne({ _id: digest(token), issuer, expiresAt: { $gt: new Date() } }).lean();
  }
  const login: RequestHandler = async (req, res) => {
    const ip = req.socket.remoteAddress ?? 'unknown';
    const now = Date.now();
    for (const [k, v] of failures) if (v.until <= now) failures.delete(k);
    const limit = failures.get(ip) ?? { until: now + 60000, count: 0 };
    if (limit.count >= 8 || failures.size >= 4096) {
      res.set('Retry-After', String(Math.ceil((limit.until - now) / 1000)));
      throw new Fault(429, 'slow_down');
    }
    const input = signIn.safeParse(req.body);
    if (
      !input.success ||
      !timingSafeEqual(
        Buffer.from(digest(input.data.key), 'hex'),
        Buffer.from(config.OWNER_KEY_HASH!, 'hex'),
      )
    ) {
      failures.set(ip, { ...limit, count: limit.count + 1 });
      throw new Fault(401, 'invalid_credentials');
    }
    failures.delete(ip);
    const token = randomBytes(32).toString('base64url');
    const expiresAt = new Date(now + config.SESSION_HOURS * 3600000);
    const state = await owner();
    await Session.create({ _id: digest(token), issuer, expiresAt });
    res.status(201).json({ token, expiresAt, epoch: state.epoch });
  };
  const guard: RequestHandler = async (req, res, next) => {
    const session = await lookup(/^Bearer ([\w-]{43})$/.exec(req.headers.authorization ?? '')?.[1]);
    if (!session) throw new Fault(401, 'unauthorized');
    res.locals.id = session._id;
    next();
  };
  const logout: RequestHandler = async (_req, res) => {
    const id = String(res.locals.id);
    await Session.deleteOne({ _id: id });
    io.in(id).disconnectSockets(true);
    res.sendStatus(204);
  };
  io.use(async (socket, next) => {
    try {
      const session = await lookup(socket.handshake.auth?.token);
      if (!session) return next(new Error('unauthorized'));
      socket.data.id = session._id;
      socket.data.until = session.expiresAt.getTime();
      next();
    } catch {
      next(new Error('unavailable'));
    }
  });
  io.on('connection', (socket) => {
    void socket.join(socket.data.id);
    const timer = setTimeout(
      () => socket.disconnect(true),
      Math.max(0, Math.min(2147483647, socket.data.until - Date.now())),
    );
    socket.on('disconnect', () => clearTimeout(timer));
  });
  return { login, guard, logout };
}
