import { Router } from 'express';
import { calendar, history, shift } from '@watch/health-engine';
import { isDeepStrictEqual } from 'node:util';
import { z } from 'zod';
import { batch, filters, profile, device, type Observation } from '@watch/validation';
import type { Server } from 'socket.io';
import type { Config } from './config';
import { auth } from './auth';
import {
  advance,
  owner,
  reset,
  transaction,
  RecordModel,
  Device,
  Owner,
  Sync,
  Session,
  Fault,
} from './models';

function filter(epoch: string, q: z.infer<typeof filters>) {
  const recordedAt = {
    ...(q.from ? { $gte: new Date(q.from) } : {}),
    ...(q.to ? { $lt: new Date(q.to) } : {}),
  };
  return {
    epoch,
    ...(q.deviceId ? { 'payload.deviceId': q.deviceId } : {}),
    ...(q.kind ? { 'payload.kind': q.kind } : {}),
    ...(q.from || q.to ? { recordedAt } : {}),
    ...(q.cursor ? { seq: { $lt: Number(q.cursor) } } : {}),
    $or: [{ expiresAt: { $exists: false } }, { expiresAt: { $gt: new Date() } }],
  };
}

export function routes(config: Config, io: Server) {
  const api = Router();
  const { login, guard, logout } = auth(config, io);
  api.post('/session', login);
  api.use(guard);
  api.delete('/session', logout);
  api.delete('/sessions', async (req, res) => {
    z.strictObject({ confirm: z.literal('SIGN OUT EVERYWHERE') }).parse(req.body);
    await Session.deleteMany({});
    io.disconnectSockets(true);
    res.sendStatus(204);
  });
  api.get('/state', async (_req, res) => {
    const { epoch, revision, profile } = await owner();
    const devices = await Device.find({ epoch }).sort({ _id: 1 }).lean();
    res.json({ epoch, revision, profile, devices: devices.map((d) => d.info) });
  });
  api.get('/analytics', async (req, res) => {
    const date = z.iso.date().refine((v) => v >= '1900-01-01' && v <= '9900-01-01');
    const query = z
      .strictObject({
        from: date.optional(),
        to: date.optional(),
        range: z.enum(['1', '7', '30', '365', 'all']).optional(),
      })
      .parse(req.query);
    const { epoch, revision, profile } = await owner();
    const to = query.to ?? calendar(profile.timeZone)(new Date().toISOString());
    const from =
      query.from ?? (query.range === 'all' ? undefined : shift(to, 1 - Number(query.range ?? 7)));
    if (
      (query.range && query.from) ||
      (from && (from > to || Date.parse(to) - Date.parse(from) > 3659 * 86400000))
    )
      throw new Fault(422, 'invalid_range');
    const report = history(profile, from, to);
    const cursor = RecordModel.find({
      ...filter(epoch, { limit: 1, from: report.scanFrom, to: report.scanUntil }),
      seq: { $lte: revision },
      'payload.kind': { $ne: 'battery' },
    })
      .sort({ recordedAt: 1 })
      .maxTimeMS(12000)
      .select('payload')
      .lean()
      .cursor();
    // Include workouts starting at the same instant as the first heart sample.
    let at = '',
      pending: Observation[] = [];
    const deadline = Date.now() + 13000;
    for await (const row of cursor) {
      if (res.destroyed) return;
      if (Date.now() > deadline) throw new Fault(503, 'shorten_range');
      const e = row.payload;
      if (at !== e.recordedAt) {
        pending.forEach(report.add);
        pending = [];
        at = e.recordedAt;
      }
      if (e.kind === 'heart') pending.push(e);
      else report.add(e);
    }
    pending.forEach(report.add);
    res.json(report.finish());
  });
  api.put('/profile', async (req, res) => {
    const input = z.strictObject({ epoch: z.uuid(), profile }).parse(req.body);
    const state = await Owner.findOneAndUpdate(
      { _id: 'owner', epoch: input.epoch },
      { $set: { profile: input.profile }, $inc: { revision: 1 } },
      { returnDocument: 'after', runValidators: true },
    );
    if (!state) throw new Fault(409, 'epoch_changed');
    io.emit('changed', { revision: state.revision });
    res.json(input.profile);
  });
  api.put('/devices', async (req, res) => {
    const { epoch, device: info } = z.strictObject({ epoch: z.uuid(), device }).parse(req.body);
    const state = await transaction(async (s) => {
      const st = await advance(s, epoch);
      await Device.updateOne(
        { _id: info.deviceId },
        { $set: { info, epoch } },
        { upsert: true, session: s, runValidators: true },
      );
      return st;
    });
    io.emit('changed', { revision: state.revision });
    res.json(info);
  });
  api.post('/sync', async (req, res) => {
    const { epoch, events } = batch.parse(req.body);
    const ack = events.map((e) => e.id);
    const now = new Date();
    if (
      events.some(
        (e) =>
          Date.parse(e.recordedAt) +
            (e.kind === 'workout' && e.source === 'manual' ? e.seconds * 1000 : 0) >
          now.getTime() + 300000,
      )
    )
      throw new Fault(422, 'future_reading');
    const expiresAt = config.RETENTION_DAYS
      ? new Date(now.getTime() + 86400000 * config.RETENTION_DAYS)
      : undefined;
    const result = await transaction(async (s) => {
      const state = await Owner.findOne({ _id: 'owner', epoch }).session(s).lean();
      if (!state) throw new Fault(409, 'epoch_changed');
      const previous = await RecordModel.find({ _id: { $in: ack } })
        .session(s)
        .lean();
      const known = new Map(previous.map((r) => [r._id, r.payload]));
      const fresh: Observation[] = [];
      for (const e of events) {
        const old = known.get(e.id);
        if (!old) fresh.push(e);
        else if (!isDeepStrictEqual(old, e)) throw new Fault(409, 'event_conflict');
      }
      if (!fresh.length) return { revision: state.revision, inserted: 0 };
      const { revision } = await advance(s, epoch, fresh.length);
      const sources = new Set(fresh.map((e) => e.deviceId));
      for (const id of sources) {
        const capabilities = [
          ...new Set(fresh.filter((v) => v.deviceId === id).map((v) => v.kind)),
        ];
        await Device.updateOne(
          { _id: id, epoch },
          {
            $setOnInsert: { 'info.deviceId': id, 'info.model': 'Other', 'info.settings': {} },
            $addToSet: { 'info.capabilities': { $each: capabilities } },
          },
          { upsert: true, session: s },
        );
      }
      await RecordModel.insertMany(
        fresh.map((payload, i) => ({
          _id: payload.id,
          epoch,
          seq: state.revision + i + 1,
          recordedAt: new Date(payload.recordedAt),
          payload,
          receivedAt: now,
          expiresAt,
        })),
        { session: s },
      );
      await Sync.create(
        [
          {
            epoch,
            revision,
            receivedAt: now,
            inserted: fresh.length,
            expiresAt: expiresAt ?? new Date(+now + 30 * 86400000),
          },
        ],
        { session: s },
      );
      return { revision, inserted: fresh.length };
    });
    if (result.inserted) io.emit('changed', { revision: result.revision });
    res.json({ epoch, ack, revision: result.revision });
  });
  api.get(['/events', '/export'], async (req, res) => {
    const q = filters.parse(req.query);
    const { epoch, revision, profile } = await owner();
    const items = await RecordModel.find(filter(epoch, q))
      .sort({ seq: -1 })
      .limit(q.limit + 1)
      .lean();
    const next = items.length > q.limit ? String(items[q.limit - 1]!.seq) : null;
    const page = { epoch, revision, events: items.slice(0, q.limit).map((r) => r.payload), next };
    if (req.path === '/export') {
      const devices = (await Device.find({ epoch }).lean()).map((d) => d.info);
      res.attachment('watch-monitor.json').json({ ...page, profile, devices });
    } else res.json(page);
  });
  api.get('/summary', async (req, res) => {
    const q = filters.parse(req.query);
    const { epoch } = await owner();
    const stats = await RecordModel.aggregate([
      {
        $match: {
          ...filter(epoch, { ...q, kind: 'heart', cursor: undefined }),
          'payload.contact': { $ne: 'absent' },
        },
      },
      {
        $group: {
          _id: null,
          count: { $sum: 1 },
          min: { $min: '$payload.bpm' },
          max: { $max: '$payload.bpm' },
          mean: { $avg: '$payload.bpm' },
          latest: { $max: '$recordedAt' },
        },
      },
      { $project: { _id: 0 } },
    ]);
    res.json({ source: 'derived', algorithm: 'hr-summary/1.0.0', heart: stats[0] ?? null });
  });
  api.delete('/data', async (req, res) => {
    const { epoch } = z
      .strictObject({ epoch: z.uuid(), confirm: z.literal('DELETE ALL SERVER DATA') })
      .parse(req.body);
    await reset(epoch);
    io.emit('reset');
    io.disconnectSockets(true);
    res.sendStatus(204);
  });
  return api;
}
