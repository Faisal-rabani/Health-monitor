import mongoose from 'mongoose';
import { configuration } from './config';
import { createApi } from './server';

async function start() {
  const config = configuration(process.env);
  const { http, io, ensureDatabase, drain } = createApi(config);
  if (config.enabled) await ensureDatabase();
  let closing = false;
  http.on('error', () => {
    console.error(JSON.stringify({ event: 'listen_failed' }));
    process.exit(1);
  });
  http.listen(config.PORT, config.HOST, () =>
    console.log(
      JSON.stringify({
        event: 'listening',
        port: config.PORT,
        sync: config.enabled,
        tls: !!config.tls,
      }),
    ),
  );
  async function shutdown() {
    if (closing) return;
    closing = true;
    drain();
    setTimeout(() => process.exit(1), 15000).unref();
    if (io) await io.close();
    else await new Promise<void>((resolve) => http.close(() => resolve()));
    await mongoose.disconnect();
    console.log(JSON.stringify({ event: 'stopped' }));
  }
  for (const signal of ['SIGINT', 'SIGTERM']) process.once(signal, () => void shutdown());
}
start().catch(() => {
  console.error(
    JSON.stringify({
      event: 'startup_failed',
      detail: 'Check configuration and MongoDB replica set availability',
    }),
  );
  process.exit(1);
});
