'use strict';
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { createRequire } = require('node:module');

// Compile the original file with its original filename for native V8 coverage.
// Each load has isolated module state; dependencies with outside effects are explicit.
function load(file, mocks = {}, globals = {}) {
  const filename = path.join(__dirname, '../../src', file);
  const nativeRequire = createRequire(filename);
  const requireMock = (id) => {
    if (Object.hasOwn(mocks, id)) return mocks[id];
    if (['./db', './mail', 'stripe', 'playwright', 'node:child_process'].includes(id)) {
      throw new Error(`Test must mock ${id}`);
    }
    return nativeRequire(id);
  };
  const module = { exports: {} };
  const extras = { process: { env: {} }, ...globals };
  vm.compileFunction(fs.readFileSync(filename, 'utf8'), ['require', 'module', 'exports', ...Object.keys(extras)], { filename })(
    requireMock, module, module.exports, ...Object.values(extras),
  );
  return module.exports;
}
function clock(start = Date.UTC(2026, 11, 2)) {
  let now = start;
  class Clock extends Date {
    constructor(...args) { super(...(args.length ? args : [now])); }
    static now() { return now; }
  }
  return { Date: Clock, advance: (ms) => { now += ms; } };
}
function timers() {
  const pending = [];
  const intervals = [];
  const add = (list) => (fn, delay) => { list.push({ fn, delay }); return { unref() {} }; };
  return { pending, intervals, setTimeout: add(pending), setInterval: add(intervals) };
}
const quiet = { log() {}, warn() {}, error() {} };
const noBrowser = { chromium: { launch: async () => { throw new Error('Browser must be mocked'); } } };
const noExec = { execFile: (_cmd, _args, callback) => callback(new Error('Command unavailable in unit test')) };
module.exports = { load, clock, timers, quiet, noBrowser, noExec };
