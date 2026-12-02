'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { PDFDocument } = require('pdf-lib');
const { fixture } = require('./burst/api-fixture.cjs');
const { load, noBrowser, noExec } = require('./burst/harness.cjs');
function failedStorage() {
  return fixture({db:async(sql)=>{
    if(/INSERT INTO files/.test(sql))throw new Error('fixture storage unavailable');
    return {rows:[]};
  }});
}
function cancelFixture() {
  const calls=[];
  const jobs=load('jobs.js',{'./db':{
    query:async(sql,params)=>{
      calls.push({sql,params});
      if(/UPDATE jobs/.test(sql))return {rows:[{id:'job_unit',status:'cancelled'}]};
      if(/UPDATE accounts/.test(sql))throw new Error('fixture refund unavailable');
      throw new Error('unexpected query');
    },
  }});
  return {jobs,calls};
}
// Executable observations: these assertions describe the current output only.
// Desired behavior is separately skipped with the matching BUGS.md reference.
test('BUG1 observation: failed enqueue leaves reservation without refund',async()=>{
  const f=fixture({enqueueError:new Error('fixture queue unavailable')});
  await assert.rejects(f.invoke('post /pdf',{html:'x',async:true}),/fixture queue unavailable/);
  assert.deepEqual(f.calls.consume,[[7,1]]);
  assert.deepEqual(f.calls.refund,[]);
});
test('BUG1 regression: failed enqueue refunds the reserved credit', {skip:'BUG1: async enqueue lacks refund handling; see BUGS.md'},async()=>{
  const f=fixture({enqueueError:new Error('fixture queue unavailable')});
  await assert.rejects(f.invoke('post /pdf',{html:'x',async:true}));
  assert.deepEqual(f.calls.refund,[[7,1]]);
});
for(const endpoint of ['image','merge']) {
  const body=endpoint==='image'?{html:'x',output:'url'}:{files:['YQ==','Yg=='],output:'url'};
  test(`BUG2 observation: ${endpoint} storage failure leaves reservation without refund`,async()=>{
    const f=failedStorage();
    await assert.rejects(f.invoke(`post /${endpoint}`,body),/fixture storage unavailable/);
    assert.deepEqual(f.calls.consume,[[7,1]]);
    assert.deepEqual(f.calls.refund,[]);
  });
  test(`BUG2 regression: ${endpoint} storage failure refunds credit`,{skip:'BUG2: image/merge hosted-output path lacks refund handling; see BUGS.md'},async()=>{
    const f=failedStorage();
    await assert.rejects(f.invoke(`post /${endpoint}`,body));
    assert.deepEqual(f.calls.refund,[[7,1]]);
  });
}
test('BUG3 observation: cancellation reports success after refund write rejects',async()=>{
  const f=cancelFixture();
  assert.deepEqual(await f.jobs.cancel(7,'job_unit'),{job_id:'job_unit',status:'cancelled'});
  assert.equal(f.calls.length,2);
});
test('BUG3 regression: cancellation does not silently succeed after failed refund', {skip:'BUG3: cancel swallows refund database rejection; see BUGS.md'},async()=>{
  const f=cancelFixture();
  await assert.rejects(f.jobs.cancel(7,'job_unit'),/fixture refund unavailable/);
});
const parser=()=>load('render.js',{playwright:noBrowser,'node:child_process':noExec});
test('BUG4 observation: truncated PDF header rejects with raw TypeError',async()=>{
  await assert.rejects(parser().mergePdfs([Buffer.from('%PDF-1.7\ntruncated')]),TypeError);
});
test('BUG5 observation: merging only zero-page inputs saves one default blank page',async()=>{
  const doc=await PDFDocument.create();
  const input=Buffer.from(await doc.save({addDefaultPage:false}));
  const r=parser();const out=await r.mergePdfs([input,input]);
  assert.deepEqual(out.pageCounts,[0,0]);
  assert.equal(await r.countPages(out.buffer),1);
});
