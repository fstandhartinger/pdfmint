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
function cancelFixture({fail=false}={}) {
  const calls=[];
  const jobs=load('jobs.js',{'./db':{
    query:async(sql,params)=>{
      calls.push({sql,params});
      if(/UPDATE jobs[\s\S]*UPDATE accounts/.test(sql)){
        if(fail)throw new Error('fixture refund unavailable');
        return {rows:[{id:'job_unit',status:'cancelled'}]};
      }
      throw new Error('unexpected query');
    },
  }});
  return {jobs,calls};
}
// Executable observations: these assertions describe the current output only.
// Desired behavior is separately skipped with the matching BUGS.md reference.
test('BUG1 regression: failed enqueue refunds the reserved credit',async()=>{
  const f=fixture({enqueueError:new Error('fixture queue unavailable')});
  await assert.rejects(f.invoke('post /pdf',{html:'x',async:true}));
  assert.deepEqual(f.calls.refund,[[7,1]]);
});
for(const endpoint of ['image','merge']) {
  const body=endpoint==='image'?{html:'x',output:'url'}:{files:['YQ==','Yg=='],output:'url'};
  test(`BUG2 regression: ${endpoint} storage failure refunds credit`,async()=>{
    const f=failedStorage();
    await assert.rejects(f.invoke(`post /${endpoint}`,body));
    assert.deepEqual(f.calls.refund,[[7,1]]);
  });
}
test('BUG3 regression: cancellation and refund are one atomic statement',async()=>{
  const f=cancelFixture();
  assert.deepEqual(await f.jobs.cancel(7,'job_unit'),{job_id:'job_unit',status:'cancelled'});
  assert.equal(f.calls.length,1);
  assert.match(f.calls[0].sql,/UPDATE jobs[\s\S]*UPDATE accounts/);
});
test('BUG3 regression: a failed cancel statement is reported, not swallowed',async()=>{
  const f=cancelFixture({fail:true});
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
