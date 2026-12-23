import { randomBytes } from 'node:crypto';
import { createCipheriv, createDecipheriv } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { z } from 'zod';
import mongoose from 'mongoose';
import { profile, event, device } from '@watch/validation';
import { configuration } from './config';
import { Owner, RecordModel, Device, transaction, connect, advance } from './models';

const record = z.strictObject({
  payload: event,
  receivedAt: z.iso.datetime(),
  expiresAt: z.iso.datetime().optional(),
});
const snapshot = z.strictObject({
  version: z.literal(1),
  profile,
  devices: z.array(device),
  events: z.array(record),
});
const header = Buffer.from('WM01');
async function main() {
  const [mode, file] = process.argv.slice(2);
  if (!file || !['backup', 'restore'].includes(mode ?? '')) throw Error();
  const key = Buffer.from(
    z
      .string()
      .regex(/^[a-f0-9]{64}$/)
      .parse(process.env.BACKUP_KEY),
    'hex',
  );
  await connect(configuration(process.env));
  if (mode === 'backup') {
    const archive = await transaction(async (s) => {
      const state = await Owner.findById('owner').session(s).orFail().lean();
      const devices = await Device.find({ epoch: state.epoch }).session(s).lean();
      const records = RecordModel.find({ epoch: state.epoch })
        .sort({ seq: 1 })
        .session(s)
        .lean()
        .cursor();
      const events = [];
      let size = 0;
      for await (const doc of records) {
        if (doc.expiresAt && doc.expiresAt.getTime() <= Date.now()) continue;
        const item = {
          payload: doc.payload,
          receivedAt: doc.receivedAt.toISOString(),
          expiresAt: doc.expiresAt?.toISOString(),
        };
        size += Buffer.byteLength(JSON.stringify(item));
        if (size > 64 * 1024 * 1024) throw Error('Use managed backup');
        events.push(item);
      }
      return { version: 1, profile: state.profile, devices: devices.map((d) => d.info), events };
    });
    const nonce = randomBytes(12);
    const cipher = createCipheriv('aes-256-gcm', key, nonce);
    cipher.setAAD(header);
    const encrypted = Buffer.concat([
      cipher.update(JSON.stringify(archive), 'utf8'),
      cipher.final(),
    ]);
    writeFileSync(file, Buffer.concat([header, nonce, cipher.getAuthTag(), encrypted]), {
      flag: 'wx',
      mode: 0o600,
    });
  } else {
    const bytes = readFileSync(file);
    if (!bytes.subarray(0, 4).equals(header)) throw Error();
    const decipher = createDecipheriv('aes-256-gcm', key, bytes.subarray(4, 16));
    decipher.setAAD(header);
    decipher.setAuthTag(bytes.subarray(16, 32));
    const plain = Buffer.concat([decipher.update(bytes.subarray(32)), decipher.final()]);
    const archive = snapshot.parse(JSON.parse(plain.toString('utf8')));
    await transaction(async (s) => {
      const state = await Owner.findById('owner').session(s).orFail().lean();
      if (
        state.revision ||
        (await RecordModel.exists({}).session(s)) ||
        (await Device.exists({}).session(s))
      )
        throw Error('Empty database required');
      const { epoch } = state;
      const events = archive.events.filter(
        (e) => !e.expiresAt || Date.parse(e.expiresAt) > Date.now(),
      );
      await advance(s, epoch, events.length + 1);
      await Owner.updateOne(
        { _id: 'owner' },
        { $set: { profile: archive.profile } },
        { session: s },
      );
      if (archive.devices.length)
        await Device.insertMany(
          archive.devices.map((info) => ({ _id: info.deviceId, epoch, info })),
          { session: s },
        );
      if (events.length)
        await RecordModel.insertMany(
          events.map((item, i) => ({
            ...item,
            epoch,
            _id: item.payload.id,
            recordedAt: item.payload.recordedAt,
            seq: i + 1,
          })),
          { session: s },
        );
    });
  }
  console.log(JSON.stringify({ event: mode + '_complete' }));
}
main()
  .catch(() => {
    console.error(
      'Maintenance failed. Check key, file, database availability and backup size. Restore requires an empty database.',
    );
    process.exitCode = 1;
  })
  .finally(() => mongoose.disconnect());
