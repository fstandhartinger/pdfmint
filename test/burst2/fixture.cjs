'use strict';
const assert = require('node:assert/strict');
const { test } = require('node:test');
const { load, clock, timers, quiet } = require('../burst/harness.cjs');

// Tokens below live only in injected module objects, never in the process environment.
function response() {
  return { statusCode: 200, headers: {}, body: null,
    set(k, v) { Object.assign(this.headers, typeof k === 'object' ? k : { [k]: v }); return this; },
    status(n) { this.statusCode = n; return this; },
    type(v) { this.contentType = v; return this; },
    json(v) { this.body = v; return this; }, send(v) { this.body = v; return this; },
  };
}
function router() {
  const routes = new Map();
  const app = {};
  for (const verb of ['get', 'post', 'use']) app[verb] = (paths, ...handlers) => {
    for (const path of Array.isArray(paths) ? paths : [paths]) routes.set(`${verb} ${path}`, handlers.at(-1));
  };
  return { app, routes };
}
async function expectFailure(reason, fn) {
  try { await fn(); } catch (e) {
    // Unexpected exceptions must fail; only an assertion of desired behavior is expected.
    if (!(e instanceof assert.AssertionError)) throw e;
    return;
  }
  throw new Error(`XPASS: ${reason}; remove strictXfail after reviewing the fix`);
}
function strictXfail(name, reason, fn) {
  test(name, async t => {
    await expectFailure(reason, fn);
    t.todo(reason);
  });
}
module.exports = { load, clock, timers, quiet, response, router, strictXfail, expectFailure };
