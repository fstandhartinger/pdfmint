'use strict';
const { test }=require('node:test');
const assert=require('node:assert/strict');
const { EventEmitter }=require('node:events');
const { load,quiet,clock,timers,router,response }=require('./burst2/fixture.cjs');
function fixture(opts={}) {
  const c=clock();const t=timers();const calls=[];const globals={};let fail=opts.fail??0;
  const api=load('visit-counter.js',{'./db':{query:async(sql,params)=>{calls.push({sql,params});if(opts.waitFor)await opts.waitFor;if(fail>0){fail--;throw new Error('synthetic database failure');}if(opts.reportError&&sql.startsWith('SELECT'))throw opts.reportError;return{rows:[]};}}},{Date:c.Date,globalThis:globals,...t,console:quiet,process:{env:opts.env??{}}});
  function record({method='GET',path='/',status=200,headers}={}){const req={method,path,headers:headers??{'user-agent':'Mozilla/5.0','sec-fetch-dest':'document'}};const res=new EventEmitter();res.statusCode=status;let next=0;api.middleware(req,res,()=>{next++;});res.emit('finish');return{next,res};}
  return{api,calls,c,t,record,state:globals.__pdfmintVisitStats};
}
for(const status of [200,201,204,301,404,500])test(`visit middleware delivered status ${status}`,async()=>{
  const h=fixture();assert.equal(h.record({status}).next,1);assert.equal(h.state.acc.size(),status===200?1:0);
  assert.equal(h.t.intervals.length,status===200?1:0);
});
for(const [method,path]of [['POST','/'],['HEAD','/'],['GET','/v1/pdf'],['GET','/healthz'],['GET','/app.css']])test(`visit middleware excludes ${method} ${path}`,()=>{const h=fixture();assert.equal(h.record({method,path}).next,1);assert.equal(h.state.acc.size(),0);});
test('visit middleware disabled creates no timers or counters',()=>{const h=fixture({env:{VISIT_STATS_DISABLED:'1'}});h.record();const {app}=router();h.api.install(app);assert.equal(h.state.acc.size(),0);assert.equal(h.t.intervals.length,0);});
test('visit middleware classification exceptions do not break request',()=>{const h=fixture();let next=0;const req={get method(){throw new Error('synthetic');}};h.api.middleware(req,{},()=>{next++;});assert.equal(next,1);});
test('visit middleware accumulation exceptions do not break response',()=>{const h=fixture();h.state.acc.add=()=>{throw new Error('synthetic');};assert.doesNotThrow(()=>h.record());});
test('visit middleware starts one unref timer for repeated requests',()=>{const h=fixture();h.record();h.record();assert.equal(h.t.intervals.length,1);assert.equal(h.t.intervals[0].delay,60000);assert.equal(h.state.acc.take()[0].views,2);});
test('visit report flushes counters before SELECT aggregation',async()=>{const h=fixture();h.record();await h.api.readReport(7);const types=h.calls.map(c=>c.sql.trim().split(/\s/)[0]);assert.ok(types.indexOf('INSERT')<types.indexOf('SELECT'));assert.equal(h.state.acc.size(),0);assert.deepEqual(h.calls.find(c=>c.sql.startsWith('INSERT')).params,['2026-12-02','/','',1,1]);});
test('visit failed schema restores counters and next read retries',async()=>{const h=fixture({fail:1});h.record();await h.api.readReport();assert.equal(h.state.acc.size(),1);await h.api.readReport();assert.equal(h.state.acc.size(),0);assert.equal(h.calls.filter(c=>c.sql.includes('CREATE TABLE')).length,2);assert.equal(h.calls.filter(c=>c.sql.startsWith('INSERT')).length,1);});
test('visit schema initialized once and retention at most hourly',async()=>{const h=fixture();await h.api.readReport();await h.api.readReport();assert.equal(h.calls.filter(c=>c.sql.includes('CREATE TABLE')).length,1);assert.equal(h.calls.filter(c=>c.sql.startsWith('DELETE')).length,1);h.c.advance(3600000);await h.api.readReport();assert.equal(h.calls.filter(c=>c.sql.startsWith('DELETE')).length,2);});
test('visit concurrent report reads share one flush',async()=>{let resolve;const waitFor=new Promise(r=>{resolve=r;});const h=fixture({waitFor});h.record();const a=h.api.readReport(),b=h.api.readReport();resolve();await Promise.all([a,b]);assert.equal(h.calls.filter(c=>c.sql.includes('CREATE TABLE')).length,1);assert.equal(h.calls.filter(c=>c.sql.startsWith('INSERT')).length,1);});
for(const [label,token,header,status]of [['missing',undefined,'',404],['short','x'.repeat(31),'',404],['wrong','x'.repeat(32),'Bearer wrong',401],['missing-header','x'.repeat(32),undefined,401],['case-sensitive','x'.repeat(32),'bearer '+'x'.repeat(32),401],['valid','x'.repeat(32),'Bearer '+'x'.repeat(32),200]])test(`visit operator auth ${label}`,async()=>{
  const h=fixture({env:{VISIT_STATS_TOKEN:token}});const {app,routes}=router();h.api.install(app);const res=response();await routes.get('get /api/operator/visits')({get:()=>header,query:{days:7}},res);
  assert.equal(res.statusCode,status);assert.equal(res.headers['Cache-Control'],'no-store');assert.equal(res.headers['X-Robots-Tag'],'noindex, nofollow');
  if(status!==200)assert.equal(h.calls.length,0);else assert.equal(res.body.days,7);
});
test('visit operator failure yields unavailable instead of zeros',async()=>{const token='x'.repeat(32);const h=fixture({env:{VISIT_STATS_TOKEN:token},reportError:new Error('unavailable')});const {app,routes}=router();h.api.install(app);const res=response();await routes.get('get /api/operator/visits')({get:()=>`Bearer ${token}`,query:{}},res);assert.equal(res.statusCode,503);assert.deepEqual(res.body,{error:'statistics_unavailable'});});
test('visit retention failure is retried and does not reject the report', async () => {
  // Seed the completed schema state; the first DB call is now the retention deletion.
  const failing = fixture({ fail: 1 }); failing.state.ready = Promise.resolve();
  await failing.api.readReport(); assert.equal(failing.state.retainedAt, 0);
  await failing.api.readReport(); assert.equal(failing.state.retainedAt, failing.c.Date.now());
  assert.equal(failing.calls.filter(c => c.sql.startsWith('DELETE')).length, 2);
});
test('visit scheduled timer performs a flush without creating a second timer', async () => {
  const h = fixture(); h.record();
  h.t.intervals[0].fn(); await h.state.flushing;
  assert.equal(h.state.acc.size(), 0); assert.equal(h.t.intervals.length, 1);
});
