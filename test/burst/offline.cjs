'use strict';
// Opt-in guard for offline runs. Imported before any application code.
for (const name of Object.keys(process.env)) {
  if (/(?:_KEY|_TOKEN|_SECRET)$/.test(name)) process.env[name] = '';
}
process.env.DATABASE_URL = '';
process.env.TEST_BASE_URL = 'http://127.0.0.1:1';
const deny = () => { throw Object.assign(new Error('Offline test: network access blocked'), { code: 'OFFLINE_TEST' }); };
globalThis.fetch = async () => deny();
require('node:net').Socket.prototype.connect = deny;
require('node:tls').connect = deny;
for (const method of ['lookup', 'resolve', 'resolve4', 'resolve6', 'resolveMx', 'resolveAny']) {
  require('node:dns')[method] = deny;
  require('node:dns').promises[method] = async () => deny();
}
