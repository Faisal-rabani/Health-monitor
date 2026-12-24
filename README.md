# Health Monitor API

Single-owner Express and Socket.IO backend with MongoDB persistence, idempotent sync, historical wellness reports and encrypted maintenance snapshots. The repository includes the shared TypeScript validation and analytics packages. Clients are maintained separately.

## Vercel for Android

Use the repository root (`./`) for new imports. Existing projects can keep `apps/backend` with access to source files outside the root directory enabled. Both locations provide vercel.json and api/server.js. Select Other and Node.js 24.x, leave build overrides off and enable Fluid compute and Vercel system environment variables. Vercel owns HTTPS. Do not supply certificate paths or bind a port there.

The backend uses TypeScript project references. Running `npm ci --include=dev --ignore-scripts --no-audit` followed by `npm run build` from apps/backend compiles shared-types, validation and health-engine before emitting the API. The repository root delegates to that same build. Keep the surrounding workspace and root lockfile available.

Set MONGO_URL and OWNER_KEY_HASH for Production only. Use the dedicated Atlas database path and a restricted database account. SESSION_HOURS and RETENTION_DAYS default to 168 and 0. Vercel uses the HTTPS origin of VERCEL_PROJECT_PRODUCTION_URL. Set API_ORIGIN to the actual public origin only when that system variable is unavailable. WEB_ORIGIN is optional for Android. Preview deployments intentionally return 503.

Check /healthz and /readyz on the production domain. Readiness requires Atlas network access from the function. Keep the database network policy restrictive. Confirm /v1/state returns 401 without a session. Set EXPO_PUBLIC_API_URL on the Android client to the verified HTTPS origin without a trailing slash.

Socket.IO uses the WebSocket transport on /socket.io/. Clients should reconnect on function timeout and refresh records after reconnect. Each worker shares a MongoDB connection pool across requests and checks socket revocation and dataset revisions every 15 seconds while connected. Login throttling is per instance. Configure platform rate limits for public production use.

## Run

Install Node 24.3 or later in the 24.x series and npm 11. From this repository root run the following commands.

```sh
npm ci --ignore-scripts
npm test
npm start
```

With no configuration, development serves process liveness on loopback port 4000. Readiness and private endpoints require a database. For local integration and recovery tests install mongod and OpenSSL and run `npm run test:integration`. On Windows the TLS fixture uses the OpenSSL executable bundled with Git for Windows. Tests start a disposable replica set with synthetic records.

## Configuration

Pass settings through your environment or an untracked apps/backend/.env file. Keep credentials in a secret manager. Never commit environment files, databases, reports, certificates or credentials.

| Variable | Purpose |
| --- | --- |
| MONGO_URL or MONGODB_URI | Credentialed Atlas SRV URI with a dedicated database path. Local development also accepts a loopback MongoDB replica set |
| OWNER_KEY_HASH | In a private terminal run `npm run create:owner`. Store the owner key in a password manager and only its verifier here |
| WEB_ORIGIN | Exact allowed web origin, including port and no trailing slash |
| API_ORIGIN | Exact API origin. Required in production |
| NODE_ENV, HOST, PORT | Production requires HTTPS and Atlas. Local defaults use loopback and port 4000 |
| TLS_CERT_FILE, TLS_KEY_FILE | Paths to a trusted certificate chain and matching private key readable by the API process |
| SESSION_HOURS | Session expiration in hours, default 168 |
| RETENTION_DAYS | New observation lifetime, default 0 retains indefinitely |

Restrict database access to the API host and its dedicated database. Use a single instance for in-process socket updates and login throttling. Never put database credentials in clients.

## API

GET /healthz checks the process. GET /readyz pings the database. POST /v1/session accepts a JSON key field and returns a token, expiry and epoch. Use a Bearer token for protected routes. Socket.IO accepts the same token through auth over WebSocket. On changed, refetch committed data.

- GET /v1/state reads goals and device metadata. PUT /v1/profile and PUT /v1/devices require the current epoch.
- POST /v1/sync accepts the current epoch and 1–100 validated events. Retry with the same UUID and payload.
- GET /v1/events and GET /v1/export support cursors. Exports contain sensitive plaintext. GET /v1/summary provides heart statistics.
- GET /v1/analytics accepts range 1, 7, 30, 365 or all, or inclusive from and to calendar dates. Metrics are descriptive wellness estimates.
- DELETE /v1/session revokes one session. DELETE /v1/sessions requires confirm equal to SIGN OUT EVERYWHERE.
- DELETE /v1/data requires the epoch and confirm equal to DELETE ALL SERVER DATA. This resets the dataset and invalidates sessions. Backups and client data remain separate.

See [schemas](packages/validation/src/index.ts) and [routes](apps/backend/src/routes.ts) for request shapes.

## Deployment and recovery

Build the API from the repository root with `docker build -f apps/backend/Dockerfile -t watch-monitor-api:phase7 .`. Verify it with `node scripts/check-image.cjs`. For Compose set WM_SECRETS_DIR to a protected external directory containing api.env, fullchain.pem and privkey.pem. The file api.env supplies MONGO_URL, OWNER_KEY_HASH, API_ORIGIN and WEB_ORIGIN. Keep credentials out of image layers. Validate using `docker compose -f infrastructure/compose.yaml config --quiet`. Use a trusted TLS endpoint with WebSocket support in front of the loopback listener.

For maintenance only, supply BACKUP_KEY as 32 random bytes encoded as 64 lowercase hex characters. Keep the key separate from backups. Run `npm run backup -w apps/backend -- <new-absolute-file>` after building. Restore only to an empty database using `npm run restore -w apps/backend -- <absolute-file>`. Stop writes, test recovery separately and verify counts before switching traffic. Use managed backups above the 64 MiB event budget.
