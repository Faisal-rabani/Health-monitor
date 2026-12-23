const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const name = process.argv[2] || 'watch-monitor-api:phase7';
assert.match(name, /^[a-z0-9][a-z0-9._:/-]+$/);
function run(args) {
  const r = spawnSync(
    'docker',
    ['run', '--rm', '--network', 'none', '--read-only', '--cap-drop', 'ALL', name, ...args],
    { encoding: 'utf8', timeout: 30000 },
  );
  if (r.error) throw r.error;
  return r;
}
const inspect = run([
  'node',
  '-e',
  `
const fs=require('node:fs');
if(process.getuid()===0)process.exit(2);
for(const root of ['apps','packages']){
 for(const path of fs.readdirSync(root,{recursive:true})){
 if(/(^|\\/)(\\.env[^/]*|android|private|src|.*\\.(apk|key|pem|sqlite))($|\\/)/i.test(path))process.exit(3);
 }
}
for(const dependency of ['express','mongoose','socket.io','@watch/validation','@watch/health-engine'])require(dependency);
require('./apps/backend/dist/routes.js');
`,
]);
assert.equal(
  inspect.status,
  0,
  'Unexpected runtime contents, user or dependencies. Check exit status ' + inspect.status,
);
const empty = run([]);
assert.equal(empty.status, 1);
assert.match(empty.stderr, /startup_failed/);
console.log(
  'PASS non-root image, runtime imports, restricted file tree, missing secrets fail closed',
);
