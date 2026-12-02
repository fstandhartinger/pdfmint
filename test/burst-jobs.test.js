'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const { load, timers, clock, quiet } = require('./burst/harness.cjs');
function fixture(opts={}) {
  const calls={db:[],fetch:[],transactions:0};
  const scheduled=timers();
  const time=clock();
  const query=async(sql,params)=>{
    calls.db.push({sql,params});
    return opts.query ? opts.query(sql,params) : {rows:[],rowCount:0};
  };
  const jobs=load('jobs.js',{
    './db':{query,tx:async(fn)=>{calls.transactions++;return fn({query});}},
    './config':{config:{publicUrl:'https://unit.invalid/'}},
  },{
    ...scheduled,Date:time.Date,console:quiet,
    fetch:async(...args)=>{calls.fetch.push(args);return opts.fetch ? opts.fetch(...args) : {ok:true,body:null};},
  });
  return {jobs,calls,scheduled,time};
}
const delivery=(extra={})=>({job_id:'job_unit',account_id:7,delivery_id:'delivery_unit',attempts:0,webhook_url:'https://receiver.invalid/hook',payload:{job_id:'job_unit',status:'succeeded',result:{filename:'报告.pdf',file_path:'/f/unit'}},body:null,...extra});
function deliveryFixture(extra={}, options={}) {
  const d=delivery(extra);
  return fixture({
    query:async(sql)=>{
      if(/SELECT \* FROM job_webhooks/.test(sql))return {rows:[d]};
      if(/SELECT webhook_secret/.test(sql)) {
        if(options.secretError)throw new Error('signing lookup unavailable');
        return {rows:options.noSecret?[]:[{webhook_secret:'unit-only-synthetic-secret'}]};
      }
      if(/UPDATE job_webhooks/.test(sql))return {rowCount:options.fenced?0:1,rows:[]};
      return {rows:[],rowCount:1};
    },...options,
  });
}
for(const webhook of [undefined,null,'https://receiver.invalid/hook']) {
  test(`queue: enqueue serializes unicode and stores webhook ${String(webhook)}`,async()=>{
    const f=fixture();
    const id=await f.jobs.enqueue(7,'pdf',{html:'报告',async:true},webhook,'unit-client');
    assert.match(id,/^job_[\w-]{16}$/);
    assert.deepEqual(f.calls.db[0].params,[id,7,'pdf','{"html":"报告","async":true}',webhook||null,'unit-client']);
  });
}
test('queue: insertion failure propagates without returning a job id',async()=>{
  const f=fixture({query:async()=>{throw new Error('database unavailable');}});
  await assert.rejects(f.jobs.enqueue(7,'pdf',{},null),/database unavailable/);
});
test('queue: missing or other-account job returns documented 404',async()=>{
  const f=fixture();
  await assert.rejects(f.jobs.get(7,'job_other'),{status:404,code:'job_not_found'});
  assert.deepEqual(f.calls.db[0].params,['job_other',7]);
});
for(const status of ['queued','running','succeeded','failed']) {
  test(`queue: projection of ${status} result`,async()=>{
    const row={id:'job_unit',kind:'pdf',status,attempts:2,created_at:'created',started_at:null,finished_at:null,result:status==='succeeded'?{url:'https://unit.invalid/f/u'}:null,error:status==='failed'?{code:'render_failed'}:null};
    const f=fixture({query:async()=>({rows:[row]})});
    const result=await f.jobs.get(7,'job_unit');
    assert.equal(result.job_id,'job_unit');
    assert.equal(result.status,status);
    assert.equal(result.attempts,2);
    assert.equal(result.url,row.result?.url);
    assert.deepEqual(result.error,row.error||undefined);
    assert.equal(result.request,undefined);
  });
}
for(const status of ['queued','running']) {
  test(`queue: cancel ${status} scopes mutation and refunds one credit`,async()=>{
    const f=fixture({query:async(sql)=>({rows:/UPDATE jobs/.test(sql)?[{id:'job_unit',status:'cancelled'}]:[],rowCount:1})});
    assert.deepEqual(await f.jobs.cancel(7,'job_unit'),{job_id:'job_unit',status:'cancelled'});
    assert.deepEqual(f.calls.db[0].params,['job_unit',7]);
    assert.match(f.calls.db[0].sql,/status IN \('queued', 'running'\)/);
    // Status change and refund are one atomic statement.
    assert.equal(f.calls.db.length,1);
    assert.match(f.calls.db[0].sql,/GREATEST\(0, credits_used - 1\)/);
    assert.match(f.calls.db[0].sql,/WHERE id = \$2 AND EXISTS \(SELECT 1 FROM cancelled\)/);
  });
}
for(const status of ['succeeded','failed','cancelled']) {
  test(`queue: repeated cancellation of ${status} cannot refund again`,async()=>{
    const f=fixture({query:async(sql)=>({rows:/SELECT status/.test(sql)?[{status}]:[]})});
    await assert.rejects(f.jobs.cancel(7,'job_unit'),{status:409,code:'job_already_finished'});
    assert.equal(f.calls.db.length,2);
    // The refund in the first statement only runs when that statement cancelled a job.
    assert.match(f.calls.db[0].sql,/EXISTS \(SELECT 1 FROM cancelled\)/);
    assert.ok(f.calls.db.slice(1).every(({sql})=>!/UPDATE accounts/.test(sql)));
  });
}
test('queue: another account cannot cancel an undiscoverable job',async()=>{
  const f=fixture();
  await assert.rejects(f.jobs.cancel(7,'job_other'),{status:404,code:'job_not_found'});
  assert.deepEqual(f.calls.db.map(c=>c.params),[['job_other',7],['job_other',7]]);
});
for(const attempts of [0,1,2]) for(const ok of [true,false]) {
  test(`delivery: attempt ${attempts+1} with HTTP ${ok?200:503}`,async()=>{
    let cancelled=0;
    const f=deliveryFixture({attempts},{fetch:async()=>({ok,status:ok?200:503,body:{cancel:async()=>{cancelled++;}}})});
    const stop=f.jobs.startWebhookWorker();
    await f.scheduled.pending.shift().fn();
    stop();
    const transition=f.calls.db.find(c=>/SET status = \$3/.test(c.sql));
    assert.equal(transition.params[2],ok?'delivered':attempts===2?'exhausted':'pending');
    assert.equal(transition.params[3],attempts+1);
    assert.equal(transition.params[4],ok?null:'HTTP 503');
    assert.equal(transition.params[5],(attempts+1)*4000);
    assert.equal(cancelled,1);
    const [url,request]=f.calls.fetch[0];
    assert.equal(url,'https://receiver.invalid/hook');
    assert.equal(request.headers['X-PDFMint-Delivery-Id'],'delivery_unit');
    const expected=crypto.createHmac('sha256','unit-only-synthetic-secret').update(`${request.headers['X-PDFMint-Timestamp']}.${request.body}`).digest('hex');
    assert.equal(request.headers['X-PDFMint-Signature'],`sha256=${expected}`);
    assert.equal(JSON.parse(request.body).url,'https://unit.invalid/f/unit');
    assert.equal(JSON.parse(request.body).file_path,undefined);
  });
}
test('delivery: retry reuses stored body bytes and stable delivery identity',async()=>{
  const body='{"job_id":"job_unit", "status":"failed", "error":{"code":"unit"}}';
  const f=deliveryFixture({attempts:1,body});
  const stop=f.jobs.startWebhookWorker();
  await f.scheduled.pending.shift().fn();stop();
  assert.equal(f.calls.fetch[0][1].body,body);
  assert.equal(f.calls.fetch[0][1].headers['X-PDFMint-Delivery-Id'],'delivery_unit');
});
for(const options of [{noSecret:true},{secretError:true}]) {
  test(`delivery: unavailable signing data ${JSON.stringify(options)} prevents provider call`,async()=>{
    const f=deliveryFixture({},options);
    const stop=f.jobs.startWebhookWorker();
    await f.scheduled.pending.shift().fn();stop();
    assert.equal(f.calls.fetch.length,0);
    const transition=f.calls.db.find(c=>/SET status = \$3/.test(c.sql));
    assert.equal(transition.params[2],'pending');
    assert.match(transition.params[4],/unavailable/i);
  });
}
test('delivery: network exception is truncated and retried',async()=>{
  const f=deliveryFixture({}, {fetch:async()=>{throw new Error('x'.repeat(500));}});
  const stop=f.jobs.startWebhookWorker();
  await f.scheduled.pending.shift().fn();stop();
  const transition=f.calls.db.find(c=>/SET status = \$3/.test(c.sql));
  assert.equal(transition.params[4].length,400);
  assert.equal(transition.params[2],'pending');
});
test('delivery: stale lease cannot project its attempt onto jobs',async()=>{
  const f=deliveryFixture({}, {fenced:true});
  const stop=f.jobs.startWebhookWorker();
  await f.scheduled.pending.shift().fn();stop();
  assert.ok(f.calls.db.some(c=>/lease_token = \$2 AND status = 'delivering'/.test(c.sql)));
  assert.ok(!f.calls.db.some(c=>/UPDATE jobs SET attempts/.test(c.sql)));
});
test('delivery: no available outbox row schedules normal polling',async()=>{
  const f=fixture();const stop=f.jobs.startWebhookWorker();
  await f.scheduled.pending.shift().fn();stop();
  assert.equal(f.calls.fetch.length,0);
  assert.equal(f.scheduled.pending[0].delay,1500);
});
test('delivery: stopping before scheduled tick performs no query',async()=>{
  const f=fixture();const stop=f.jobs.startWebhookWorker();stop();
  await f.scheduled.pending.shift().fn();
  assert.equal(f.calls.db.length,0);
  assert.equal(f.scheduled.pending.length,0);
});
for(const fail of [false,true]) {
  test(`worker: ${fail?'render error':'success'} conditionally finalizes claimed job`,async()=>{
    const job={id:'job_unit',request:{html:'unit'}};
    const f=fixture({query:async(sql)=>({rows:/SELECT \* FROM jobs/.test(sql)?[job]:[],rowCount:1})});
    const stop=f.jobs.startWorker(async(received)=>{
      assert.equal(received,job);
      if(fail)throw Object.assign(new Error('x'.repeat(500)),{code:'unit_error',hint:'unit hint'});
      return {filename:'unit.pdf'};
    });
    await f.scheduled.pending.shift().fn();stop();
    const final=f.calls.db.find(c=>new RegExp(`SET status = '${fail?'failed':'succeeded'}'`).test(c.sql));
    assert.match(final.sql,/AND status = 'running'/);
    assert.equal(final.params[0],'job_unit');
    if(fail){assert.equal(JSON.parse(final.params[1]).message.length,400);assert.equal(JSON.parse(final.params[1]).hint,'unit hint');}
    else assert.deepEqual(JSON.parse(final.params[1]),{filename:'unit.pdf'});
    assert.match(f.calls.db.find(c=>/SELECT \* FROM jobs/.test(c.sql)).sql,/FOR UPDATE SKIP LOCKED/);
  });
}
test('worker: no queued job never invokes renderer',async()=>{
  const f=fixture();let ran=false;
  const stop=f.jobs.startWorker(async()=>{ran=true;});
  await f.scheduled.pending.shift().fn();stop();
  assert.equal(ran,false);
});
test('reaper: pending or leased delivery prevents cleanup of terminal job',async()=>{
  const f=fixture();f.jobs.startJobReaper();
  assert.equal(f.scheduled.intervals[0].delay,6*3600*1000);
  await f.scheduled.intervals[0].fn();
  assert.match(f.calls.db[0].sql,/interval '7 days'/);
  assert.match(f.calls.db[0].sql,/NOT EXISTS/);
  assert.match(f.calls.db[0].sql,/w.status IN \('pending','delivering'\)/);
});
