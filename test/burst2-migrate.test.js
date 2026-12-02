'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { load, quiet } = require('./burst2/fixture.cjs');
function fixture(failAt=-1){
  const calls=[];const error=new Error('synthetic migration failure');const extras=['SELECT recovery_marker','SELECT job_marker','SELECT ads_marker'];let active=0,peak=0;
  const api=load('migrate.js',{'./db':{query:async sql=>{calls.push(sql);active++;peak=Math.max(peak,active);await Promise.resolve();active--;if(calls.length-1===failAt)throw error;}},'./internal':{SQL_PREDICATE:'unit_predicate'},'./recovery':{migration:[extras[0]]},'./job-webhook-schema':{migration:[extras[1]]},'./ads':{migration:[extras[2]]}},{console:quiet});
  return{api,calls,error,extras,peak:()=>peak};
}
test('migration load has no query side effects',()=>assert.equal(fixture().calls.length,0));
test('migration executes statements sequentially',async()=>{const h=fixture();await h.api.migrate();assert.equal(h.peak(),1);assert.ok(h.calls.length>25);assert.match(h.calls[0],/CREATE EXTENSION IF NOT EXISTS pgcrypto/);});
test('migration composes extension statements in declared order',async()=>{const h=fixture();await h.api.migrate();assert.deepEqual(h.calls.filter(s=>s.startsWith('SELECT')),h.extras);});
test('migration internal backfill is one-directional',async()=>{const h=fixture();await h.api.migrate();assert.ok(h.calls.includes('UPDATE accounts SET internal = true WHERE NOT internal AND (unit_predicate)'));assert.ok(!h.calls.some(s=>/SET internal = false/i.test(s)));});
test('migration quota default uses UTC without rewriting existing periods',async()=>{const h=fixture();await h.api.migrate();assert.match(h.calls.at(-1),/ALTER COLUMN period_start/);assert.match(h.calls.at(-1),/AT TIME ZONE 'UTC'/);assert.ok(!h.calls.some(s=>/UPDATE accounts SET period_start/i.test(s)));});
test('migration can be invoked twice and preserves statement order',async()=>{const h=fixture();await h.api.migrate();const once=h.calls.slice();await h.api.migrate();assert.deepEqual(h.calls.slice(once.length),once);});
for(const index of [0,1,7,20])test(`migration failure at statement ${index} stops later writes`,async()=>{const h=fixture(index);await assert.rejects(h.api.migrate(),e=>e===h.error);assert.equal(h.calls.length,index+1);});
