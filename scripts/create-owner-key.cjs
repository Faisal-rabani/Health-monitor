const { randomBytes, createHash } = require('node:crypto');
if (!process.stdout.isTTY) throw Error('Run interactively in a private terminal');
const key = randomBytes(32).toString('base64url');
console.log('Keep this owner key in your password manager. Never put it in a client build.');
console.log(key);
console.log('Set only the following verifier on the backend.');
console.log('OWNER_KEY_HASH=' + createHash('sha256').update(key).digest('hex'));
