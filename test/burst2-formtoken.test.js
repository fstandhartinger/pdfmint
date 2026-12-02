'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { load, clock, strictXfail } = require('./burst2/fixture.cjs');
function fixture() {
  const c = clock();
  return { c, api: load('formtoken.js', { './config': { config: { sessionSecret: 'synthetic-only' } } }, { Date: c.Date }) };
}
for (const [age, ok] of [[-1,false],[0,false],[1,false],[2999,false],[3000,true],[3001,true],[3600000,true],[7199999,true],[7200000,true],[7200001,false]]) {
  test(`form token age ${age} ms accepted=${ok}`, () => {
    const { c, api } = fixture();
    assert.equal(api.check('signup', api.issue('signup', c.Date.now() - age)), ok);
  });
}
for (const [label, value] of [['undefined',undefined],['null',null],['boolean',true],['number',123],['array',[]],['object',{}],['empty',''],['dot','.x'],['no dot','abcdef'],['NaN','NaN.x'],['Infinity','Infinity.x'],['empty signature','123.'],['extra dot','123.x.y']]) {
  test(`form token malformed ${label}`, () => assert.equal(fixture().api.check('signup', value), false));
}
for (const kind of ['signup', 'forgot-password', '', '漢字', 'a:b']) {
  test(`form token binds kind ${JSON.stringify(kind)}`, () => {
    const { c, api } = fixture(); const token = api.issue(kind); c.advance(3000);
    assert.equal(api.check(kind, token), true);
    assert.equal(api.check(kind + '-different', token), false);
  });
}
test('form token rejects a changed timestamp', () => {
  const { c, api } = fixture(); const token = api.issue('x'); c.advance(5000);
  assert.equal(api.check('x', token.replace(/^\d+/, String(c.Date.now() - 3000))), false);
});
test('form token rejects a changed same-length signature', () => {
  const { c, api } = fixture(); const token = api.issue('x'); c.advance(3000);
  const [stamp, sig] = token.split('.');
  assert.equal(api.check('x', stamp + '.' + (sig[0] === 'a' ? 'b' : 'a') + sig.slice(1)), false);
});
test('form token session-secret isolation', () => {
  const c = clock(); const deps = secret => ({ './config': { config: { sessionSecret: secret } } });
  const a = load('formtoken.js', deps('first-synthetic'), { Date: c.Date });
  const b = load('formtoken.js', deps('second-synthetic'), { Date: c.Date });
  const token = a.issue('x'); c.advance(3000);
  assert.equal(b.check('x', token), false);
});
strictXfail('BUG2-FORM: non-ASCII signature is rejected without throwing', 'BUG2-FORM: equal character counts can have unequal UTF-8 byte lengths', () => {
  const { c, api } = fixture();
  assert.doesNotThrow(() => assert.equal(api.check('signup', `${c.Date.now()-3000}.${'é'.repeat(64)}`), false));
});
