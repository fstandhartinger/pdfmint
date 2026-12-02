'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { expectFailure } = require('./burst2/fixture.cjs');

test('strict xfail accepts a failed desired-behavior assertion', async () => {
  await expectFailure('unit', () => assert.equal('actual', 'desired'));
});
test('strict xfail accepts a failed async assertion', async () => {
  await expectFailure('unit', async () => { await Promise.resolve(); assert.fail('desired behavior'); });
});
test('strict xfail treats unexpected success as a failure', async () => {
  await assert.rejects(expectFailure('unit', () => {}), /XPASS: unit/);
});
test('strict xfail propagates unexpected exceptions unchanged', async () => {
  const error = new RangeError('synthetic unrelated failure');
  await assert.rejects(expectFailure('unit', () => { throw error; }), e => e === error);
});
test('strict xfail propagates unexpected async rejection unchanged', async () => {
  const error = new Error('synthetic unrelated rejection');
  await assert.rejects(expectFailure('unit', async () => { throw error; }), e => e === error);
});
