'use strict';
const { test }=require('node:test');
const assert=require('node:assert/strict');
const { load,quiet,router,response,clock }=require('./burst2/fixture.cjs');
function fixture(opts={}) {
  const {app,routes}=router();const calls=[];const c=clock();
  const row=opts.day??{n:10,ok:7,caller:2,p50:'12',p95:'40',worst:'70'};
  const query=async(sql,params)=>{calls.push({sql,params});if(opts.queryError&&sql!=='SELECT 1')throw opts.queryError;if(sql==='SELECT 1'){if(opts.dbDown)throw new Error('synthetic unavailable');return {rows:[{}]};}if(/GROUP BY 1/.test(sql))return{rows:opts.hours??[]};if(/7 days/.test(sql))return{rows:[opts.week??{n:100,ok:90,caller:5}]};return{rows:[row]};};
  const api=load('status.js',{express:{Router:()=>app},'./db':{query},'./config':{config:{origin:'synthetic-origin'}},'./render':{stats:()=>({active:2,queued:3})},'./web':{shell:(title,body,options)=>({title,body,options})}},{Date:c.Date,process:{uptime:()=>opts.uptime??120},console:quiet});
  return{api,calls,routes,c};
}
test('status snapshot computes rates and converts duration strings',async()=>{
  const {api,calls}=fixture();const s=await api.snapshot();assert.equal(s.status,'operational');assert.equal(s.database,'reachable');
  assert.deepEqual(s.last_24h,{documents:10,succeeded:7,failed:3,rejected_requests:2,service_failures:1,success_rate:70,service_success_rate:87.5,render_ms_p50:12,render_ms_p95:40,render_ms_max:70});
  assert.equal(s.last_7d.service_success_rate,94.74);assert.deepEqual(s.renderer,{active:2,queued:3,browser_ready:true});assert.equal(calls.length,4);
});
for(const [n,ok,caller] of [[0,0,0],[1,1,0],[1,0,1],[3,1,1],[7,2,3],[100,99,0]])test(`status rate boundary n=${n} ok=${ok} caller=${caller}`,async()=>{
  const s=await fixture({day:{n,ok,caller,p50:null,p95:null,worst:null},week:{n,ok,caller}}).api.snapshot();
  assert.equal(s.last_24h.success_rate,n?Number((100*ok/n).toFixed(2)):null);
  assert.equal(s.last_24h.service_success_rate,n>caller?Number((100*ok/(n-caller)).toFixed(2)):null);
  assert.equal(s.last_7d.service_failures,n-ok-caller);assert.equal(s.last_24h.render_ms_p50,null);
});
test('status probe failure yields degraded snapshot',async()=>{const s=await fixture({dbDown:true}).api.snapshot();assert.equal(s.status,'degraded');assert.equal(s.database,'unreachable');});
test('status aggregate failure propagates instead of a zero report',async()=>{const error=new Error('synthetic query');await assert.rejects(fixture({queryError:error}).api.snapshot(),e=>e===error);});
test('status queries scope origin and exclude internal accounts',async()=>{const h=fixture();await h.api.snapshot();for(const {sql,params}of h.calls.slice(0,3)){assert.match(sql,/AND NOT a.internal/);assert.match(sql,/coalesce\(u.origin, \$1\) = \$1/);assert.equal(params[0],'synthetic-origin');assert.ok(params[1].includes('invalid_pdf'));assert.ok(!params[1].includes('browser_crashed'));}});
test('status maps hourly output without including extra row fields',async()=>{const s=await fixture({hours:[{hour:'2026-12-02T00:00:00Z',n:12,failed:2,extra:'synthetic'}]}).api.snapshot();assert.deepEqual(s.hourly,[{hour:'2026-12-02T00:00:00Z',documents:12,failed:2}]);});
test('status JSON handler sets no-store',async()=>{const h=fixture();const res=response();await h.routes.get('get /status.json')({},res,assert.ifError);assert.equal(res.headers['Cache-Control'],'no-store');assert.equal(res.body.status,'operational');});
test('status JSON handler forwards aggregate error',async()=>{const error=new Error('query');const h=fixture({queryError:error});let next;await h.routes.get('get /status.json')({},response(),e=>{next=e;});assert.equal(next,error);});
for(const [uptime,text]of [[120,'2m'],[3600,'60m'],[3601,'1h 0m'],[86400,'24h 0m'],[90001,'1d 1h']])test(`status HTML uptime ${uptime}`,async()=>{
  const h=fixture({uptime});const res=response();await h.routes.get('get /status')({},res,assert.ifError);
  assert.equal(res.contentType,'html');assert.ok(res.body.body.includes(text));assert.equal(res.body.options.canonical,'/status');assert.equal(res.body.options.robots,'index, follow');
  assert.equal((res.body.body.match(/<i class="empty"/g)??[]).length,24);
});
test('status HTML bars show in-window failures and empty slots',async()=>{
  const h=fixture({hours:[{hour:'2026-12-02T00:00:00Z',n:10,failed:1},{hour:'2026-12-01T23:00:00Z',n:1,failed:0}]});const res=response();await h.routes.get('get /status')({},res,assert.ifError);
  assert.equal((res.body.body.match(/<i class="empty"/g)??[]).length,22);assert.match(res.body.body,/height:100%;background:var\(--danger\)/);assert.match(res.body.body,/height:10%;background:var\(--accent\)/);
});
