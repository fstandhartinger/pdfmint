'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const { load, clock, timers } = require('./burst/harness.cjs');
function fixture(replies = []) {
  const calls = [];
  const time = clock();
  const scheduled = timers();
  const auth = load('auth.js', { './db': { query: async (...args) => {
    calls.push(args);
    if (!replies.length) throw new Error('Unexpected database query');
    const reply = replies.shift();
    if (reply instanceof Error) throw reply;
    return reply;
  } } }, { Date:time.Date, setTimeout:scheduled.setTimeout });
  return { auth, calls, time, scheduled };
}
const req = (headers = {}) => ({ get: (name) => headers[name] });
const key = 'pm_live_unit-only';
for (const headers of [{},{authorization:''},{authorization:'Basic fake'},{'x-api-key':'   '},{authorization:'Bearer    '}]) {
  test(`auth: missing key ${JSON.stringify(headers)}`, async () => {
    const f = fixture();
    await assert.rejects(f.auth.authenticate(req(headers)), { status:401, code:'missing_api_key' });
    assert.equal(f.calls.length, 0);
  });
}
for (const headers of [{authorization:'Bearer wrong'},{'x-api-key':'wrong'},{authorization:'bearer PM_LIVE_wrong'}]) {
  test(`auth: malformed key ${JSON.stringify(headers)}`, async () => {
    const f = fixture();
    await assert.rejects(f.auth.authenticate(req(headers)), { status:401,code:'invalid_api_key' });
    assert.equal(f.calls.length, 0);
  });
}
for (const headers of [{authorization:`Bearer ${key}`},{authorization:`bEaReR   ${key}  `},{'x-api-key':`  ${key} `}]) {
  test(`auth: accepted header ${Object.keys(headers)[0]} ${headers.authorization?.startsWith('bEaReR') || false}`, async () => {
    const account = {id:7,key_id:9,period_start:'2026-12-01T00:00:00Z'};
    const f = fixture([{rows:[account]}, {rows:[]}]);
    assert.equal(await f.auth.authenticate(req(headers)), account);
    assert.deepEqual(f.calls[0][1], [crypto.createHash('sha256').update(key).digest('hex')]);
    assert.match(f.calls[0][0], /revoked_at IS NULL AND a.quarantined_at IS NULL/);
    assert.deepEqual(f.calls[1][1], [9]);
  });
}
test('auth: unknown or revoked key fails before period changes', async () => {
  const f = fixture([{rows:[]}]);
  await assert.rejects(f.auth.authenticate(req({authorization:`Bearer ${key}`})), {status:401,code:'invalid_api_key'});
  assert.equal(f.calls.length, 1);
});
test('auth: authorization bearer takes priority over alternate header', async () => {
  const f = fixture();
  await assert.rejects(f.auth.authenticate(req({authorization:'Bearer wrong','x-api-key':key})), {code:'invalid_api_key'});
  assert.equal(f.calls.length, 0);
});
test('auth: prior UTC month rolls quota and returns refreshed account', async () => {
  const old = {id:7,key_id:9,period_start:'2026-11-30T23:59:59Z'};
  const fresh = {...old,credits_used:0,period_start:'2026-12-01T00:00:00Z'};
  const f = fixture([{rows:[old]},{rows:[fresh]},{rows:[]}]);
  assert.equal(await f.auth.authenticate(req({'x-api-key':key})), fresh);
  assert.match(f.calls[1][0], /AT TIME ZONE 'UTC'/);
  assert.deepEqual(f.calls[1][1], [7]);
});
test('auth: last-used write failure does not invalidate authenticated account', async () => {
  const account = {id:7,key_id:9,period_start:'2026-12-01'};
  const f = fixture([{rows:[account]},new Error('unavailable')]);
  assert.equal(await f.auth.authenticate(req({'x-api-key':key})), account);
});
for (const [used, limit] of [[1,10],[10,10],[4999,5000],[250000,250000]]) {
  test(`quota: reservation returns exact remaining ${used}/${limit}`, async () => {
    const f = fixture([{rows:[{credits_used:used,credits_limit:limit}]}]);
    assert.deepEqual(await f.auth.consumeCredits(7,3), {used,limit,remaining:limit-used});
    assert.deepEqual(f.calls[0][1],[7,3]);
    assert.match(f.calls[0][0], /credits_used \+ \$2 <= credits_limit/);
  });
}
for (const account of [{credits_used:10,credits_limit:10,plan:'free'},{credits_used:5000,credits_limit:5000,plan:'starter'},{credits_used:0,credits_limit:0,plan:'free'},null]) {
  test(`quota: exhausted or unconfigured ${JSON.stringify(account)}`, async () => {
    const f = fixture([{rows:[]},{rows:account ? [account] : []}]);
    await assert.rejects(f.auth.consumeCredits(7), (e) => e.status === 402 && e.code === (account?.credits_limit ? 'quota_exceeded':'plan_required') && e.docs === '/docs#quota');
    assert.equal(f.calls.length, 2);
  });
}
test('quota: database reservation failure propagates without fallback query', async () => {
  const f = fixture([new Error('database unavailable')]);
  await assert.rejects(f.auth.consumeCredits(7), /database unavailable/);
  assert.equal(f.calls.length, 1);
});
test('quota: refund clamps at zero and treats write failure as best effort', async () => {
  const f = fixture([{rows:[]},new Error('unavailable')]);
  await f.auth.refundCredits(7,4);
  await f.auth.refundCredits(7);
  assert.match(f.calls[0][0], /GREATEST\(0, credits_used - \$2\)/);
  assert.deepEqual(f.calls.map((c)=>c[1]), [[7,4],[7,1]]);
});
for (const count of [0,1]) {
  test(`auth: refuse revocation with ${count} active keys`, async () => {
    const f = fixture([{rows:Array.from({length:count},()=>({key_prefix:'unit'}))}]);
    await assert.rejects(f.auth.revokeApiKey(7,'unit'), {status:409,code:'last_key'});
    assert.equal(f.calls.length,1);
  });
}
test('auth: revoke only requested prefix within account', async () => {
  const f = fixture([{rows:[{},{}]},{rowCount:1}]);
  assert.equal(await f.auth.revokeApiKey(7,'unit'),1);
  assert.deepEqual(f.calls[1][1],[7,'unit']);
});
test('auth: pending key is consumed only once and isolated by session', () => {
  const f = fixture();
  f.auth.stashKeyForSession('s1','first');
  f.auth.stashKeyForSession('s2','second');
  assert.equal(f.auth.takeKeyForSession('s1'),'first');
  assert.equal(f.auth.takeKeyForSession('s1'),null);
  assert.equal(f.auth.takeKeyForSession('s2'),'second');
});
test('auth: pending key expires at exact ten-minute boundary', () => {
  const f = fixture();
  f.auth.stashKeyForSession('s1','unit');
  f.time.advance(600000);
  assert.equal(f.auth.takeKeyForSession('s1'),null);
  assert.equal(f.scheduled.pending[0].delay,600000);
});
test('auth: pending key remains usable just before expiry', () => {
  const f = fixture();
  f.auth.stashKeyForSession('s1','unit');
  f.time.advance(599999);
  assert.equal(f.auth.takeKeyForSession('s1'),'unit');
});
test('auth: absent session performs no query', async () => {
  const f = fixture();
  assert.equal(await f.auth.accountForSession(''),null);
  assert.equal(f.calls.length,0);
});
test('auth: unknown session returns null', async () => {
  const f = fixture([{rows:[]}]);
  assert.equal(await f.auth.accountForSession('unknown'),null);
  assert.match(f.calls[0][0], /expires_at > now\(\).*quarantined_at IS NULL/);
});
