import mongoose, { Schema } from 'mongoose';
import { randomUUID } from 'node:crypto';
import {
  event,
  profile,
  device,
  type Observation,
  type Profile,
  type RegisteredDevice,
} from '@watch/validation';
import type { Config } from './config';

const opts = {
  versionKey: false as const,
  strict: 'throw' as const,
  bufferCommands: false,
  minimize: false,
};
const string = { type: String, required: true as const };
const date = { type: Date, required: true as const };
const expires = { type: Date, expires: 0 };
const defaults: Profile = { timeZone: 'UTC', stepGoal: 10000, sleepGoalMinutes: 480 };
export const Owner = mongoose.model(
  'Owner',
  new Schema<{ _id: string; epoch: string; revision: number; profile: Profile }>(
    {
      _id: string,
      epoch: string,
      revision: { type: Number, required: true },
      profile: {
        type: Schema.Types.Mixed,
        required: true,
        validate: (v: unknown) => profile.safeParse(v).success,
      },
    },
    opts,
  ),
  'owner',
);
export const Session = mongoose.model(
  'Session',
  new Schema(
    {
      _id: string,
      issuer: string,
      expiresAt: { ...expires, required: true },
    },
    opts,
  ),
  'sessions',
);
export const Device = mongoose.model(
  'Device',
  new Schema<{ _id: string; epoch: string; info: RegisteredDevice }>(
    {
      _id: string,
      epoch: string,
      info: {
        type: Schema.Types.Mixed,
        required: true,
        validate: (v: unknown) => device.safeParse(v).success,
      },
    },
    opts,
  ),
  'devices',
);
const records = new Schema<{
  _id: string;
  epoch: string;
  seq: number;
  recordedAt: Date;
  receivedAt: Date;
  expiresAt?: Date;
  payload: Observation;
}>(
  {
    _id: string,
    epoch: string,
    seq: { type: Number, required: true },
    recordedAt: date,
    receivedAt: date,
    expiresAt: expires,
    payload: {
      type: Schema.Types.Mixed,
      required: true,
      validate: (v: unknown) => event.safeParse(v).success,
    },
  },
  opts,
);
records.index({ epoch: 1, seq: -1 }, { unique: true });
records.index({ epoch: 1, recordedAt: -1 });
records.index({ epoch: 1, 'payload.kind': 1, recordedAt: -1 });
records.index({ epoch: 1, 'payload.deviceId': 1, recordedAt: -1 });
export const RecordModel = mongoose.model('Observation', records, 'observations');
const sync = new Schema(
  {
    epoch: string,
    revision: { type: Number, required: true },
    receivedAt: date,
    inserted: { type: Number, required: true },
    expiresAt: expires,
  },
  opts,
);
sync.index({ epoch: 1, revision: -1 });
export const Sync = mongoose.model('Sync', sync, 'sync_records');
export async function connect(c: Config) {
  if (!c.MONGODB_URI) throw Error('Database required');
  await mongoose.connect(c.MONGODB_URI, {
    serverSelectionTimeoutMS: 6000,
    maxPoolSize: c.managed ? 5 : 10,
    maxIdleTimeMS: 60000,
    autoIndex: true,
    ...(c.MONGODB_URI.startsWith('mongodb+srv:') ? { tls: true } : {}),
  });
  const hello = await mongoose.connection.db!.command({ hello: 1 });
  if (!hello.setName && hello.msg !== 'isdbgrid') throw Error('Transactions require replica set');
  await Promise.all([Owner.init(), Session.init(), Device.init(), RecordModel.init(), Sync.init()]);
  await Owner.updateOne(
    { _id: 'owner' },
    { $setOnInsert: { epoch: randomUUID(), revision: 0, profile: defaults } },
    { upsert: true },
  );
}
export const owner = () => Owner.findById('owner').orFail().lean();
export const transaction = <T>(fn: (session: mongoose.ClientSession) => Promise<T>) =>
  mongoose.connection.transaction(fn, {
    readConcern: { level: 'snapshot' },
    writeConcern: { w: 'majority' },
  });
export class Fault extends Error {
  constructor(
    public status: number,
    public code: string,
  ) {
    super(code);
  }
}
export async function advance(s: mongoose.ClientSession, epoch: string, count = 1) {
  const state = await Owner.findOneAndUpdate(
    { _id: 'owner', epoch },
    { $inc: { revision: count } },
    { session: s, returnDocument: 'after' },
  ).lean();
  if (!state) throw new Fault(409, 'epoch_changed');
  return state;
}
export async function reset(epoch: string) {
  return transaction(async (s) => {
    await advance(s, epoch);
    await RecordModel.deleteMany({ epoch }, { session: s });
    await Device.deleteMany({ epoch }, { session: s });
    await Sync.deleteMany({ epoch }, { session: s });
    await Session.deleteMany({}, { session: s });
    await Owner.updateOne(
      { _id: 'owner' },
      { $set: { epoch: randomUUID(), revision: 0, profile: defaults } },
      { session: s },
    );
  });
}
