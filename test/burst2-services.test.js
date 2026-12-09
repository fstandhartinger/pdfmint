'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { load, quiet } = require('./burst2/fixture.cjs');
function dbFixture(opts={}) {
  const calls={sql:[],release:0,connect:0,options:null,events:[]};
  const client={query:async sql=>{calls.sql.push(sql);if(opts.fail===sql)throw opts.error;},release:()=>{calls.release++;},on(){},removeListener(){}};
  class Pool {
    constructor(options){calls.options=options;}
    on(...args){calls.events.push(args);}
    async connect(){calls.connect++;if(opts.connectError)throw opts.connectError;return client;}
    async query(...args){calls.forward=args;return opts.result;}
  }
  const api=load('db.js', {pg:{Pool},'./config':{config:{databaseUrl:opts.url??''}}},{process:{env:opts.env??{}},console:quiet});
  return {api,calls,client};
}
for(const url of ['', 'postgres://localhost/unit','postgres://127.0.0.1/unit','postgres://database.invalid/unit']) test(`db pool config ${url||'empty'}`,()=>{
  const {calls}=dbFixture({url});assert.equal(calls.options.connectionString,url);
  assert.deepEqual(calls.options.ssl,/localhost|127\.0\.0\.1/.test(url)?false:{rejectUnauthorized:false});
  assert.equal(calls.options.max,5);assert.equal(calls.options.connectionTimeoutMillis,10000);
  assert.equal(calls.options.idleTimeoutMillis,30000);assert.equal(calls.events[0][0],'error');
  assert.doesNotThrow(()=>calls.events[0][1](new Error('synthetic idle error')));
});
test('db custom pool size',()=>assert.equal(dbFixture({env:{PG_POOL_MAX:'3'}}).calls.options.max,3));
test('db query preserves parameters and result',async()=>{
  const result={rows:[{n:9}]};const {api,calls}=dbFixture({result});const params=['synthetic'];
  assert.equal(await api.query('SELECT $1',params),result);assert.deepEqual(calls.forward,['SELECT $1',params]);
});
for(const result of [undefined,null,0,false,{unit:true}]) test(`db transaction returns ${JSON.stringify(result)}`,async()=>{
  const {api,calls,client}=dbFixture();assert.equal(await api.tx(async c=>{assert.equal(c,client);calls.sql.push('WORK');return result;}),result);
  assert.deepEqual(calls.sql,['BEGIN','WORK','COMMIT']);assert.equal(calls.release,1);
});
for(const phase of ['BEGIN','WORK','COMMIT']) test(`db transaction ${phase} error rolls back and releases`,async()=>{
  const error=new Error(phase);const {api,calls}=dbFixture({fail:phase,error});
  await assert.rejects(api.tx(async c=>{await c.query('WORK');}),e=>e===error);
  assert.equal(calls.sql.at(-1),'ROLLBACK');assert.equal(calls.release,1);
  assert.ok(!calls.sql.includes('COMMIT')||phase==='COMMIT');
});
test('db rollback error preserves callback error and releases',async()=>{
  const original=new Error('original');const {api,calls}=dbFixture({fail:'ROLLBACK',error:new Error('rollback')});
  await assert.rejects(api.tx(async()=>{throw original;}),e=>e===original);assert.equal(calls.release,1);
});
test('db connection error never releases an unacquired client',async()=>{
  const error=new Error('connect');const {api,calls}=dbFixture({connectError:error});
  await assert.rejects(api.tx(()=>assert.fail('no callback')),e=>e===error);assert.equal(calls.release,0);assert.deepEqual(calls.sql,[]);
});
function mailFixture(env={}, error) {
  const calls={transports:[],messages:[],fetch:[]};
  const api=load('mail.js',{nodemailer:{createTransport:options=>{calls.transports.push(options);return{sendMail:async payload=>{calls.messages.push(payload);if(error)throw error;}};}}},{process:{env},fetch:async(...args)=>{calls.fetch.push(args);throw new Error('unexpected provider call');}});
  return {api,calls};
}
test('mail transport default has timeouts and TLS',()=>{
  const {api,calls}=mailFixture();api.transport();const out=calls.transports[0];
  assert.equal(out.host,'localhost');assert.equal(out.port,587);assert.equal(out.secure,false);
  assert.equal(out.requireTLS,true);assert.equal(out.ignoreTLS,false);assert.equal(out.auth,undefined);
  assert.deepEqual(out.tls,{servername:'localhost'});assert.equal(out.connectionTimeout,10000);assert.equal(out.greetingTimeout,10000);assert.equal(out.socketTimeout,15000);
});
for(const [name,value,field,expected] of [['SMTP_HOST','smtp.invalid','host','smtp.invalid'],['SMTP_PORT','465','port',465],['SMTP_SECURE','true','secure',true],['SMTP_SECURE','TRUE','secure',false],['SMTP_REQUIRE_TLS','false','requireTLS',false],['SMTP_REQUIRE_TLS','false','ignoreTLS',true],['SMTP_REQUIRE_TLS','0','requireTLS',true]]) {
  test(`mail setting ${name}=${value} affects ${field}`,()=>{const {api,calls}=mailFixture({[name]:value});api.transport();assert.equal(calls.transports[0][field],expected);});
}
for(const [env,expected] of [[{SMTP_HOST:'smtp.invalid'},'smtp.invalid'],[{SMTP_HOST:'smtp.invalid',SMTP_TLS_SERVERNAME:'tls.invalid'},'tls.invalid'],[{SMTP_TLS_SERVERNAME:'tls.invalid'},'tls.invalid']]) test(`mail servername ${expected} ${JSON.stringify(env)}`,()=>{
  const {api,calls}=mailFixture(env);api.transport();assert.equal(calls.transports[0].tls.servername,expected);
});
test('mail SMTP auth passed only when username exists',()=>{
  const a=mailFixture({SMTP_USER:'synthetic-user',SMTP_PASS:'synthetic-password'});a.api.transport();assert.deepEqual(a.calls.transports[0].auth,{user:'synthetic-user',pass:'synthetic-password'});
  const b=mailFixture({SMTP_PASS:'synthetic-password'});b.api.transport();assert.equal(b.calls.transports[0].auth,undefined);
});
test('mail forwards SMTP envelope exactly',async()=>{
  const {api,calls}=mailFixture();const payload={from:{name:'Unit',address:'noreply@example.invalid'},to:'recipient@example.invalid',subject:'Unit',text:'synthetic body'};
  await api.sendMail(payload);assert.deepEqual(calls.messages,[payload]);assert.equal(calls.transports.length,1);assert.equal(calls.fetch.length,0);
});
test('mail SMTP error is propagated unchanged',async()=>{
  const error=new Error('synthetic unavailable');const {api}=mailFixture({},error);
  await assert.rejects(api.sendMail({}),e=>e===error);
});
for(const status of [200,202,400,401,429,500]) test(`mail mocked HTTP provider status ${status}`,async()=>{
  const calls=[];let smtp=0;
  const api=load('mail.js',{nodemailer:{createTransport:()=>{smtp++;throw new Error('SMTP should not run');}}},{process:{env:{RESEND_API_KEY:'synthetic-provider-only'}},fetch:async(url,options)=>{calls.push({url,options});return{ok:status<300,status};}});
  const payload={from:'ignored@example.invalid',to:'recipient@example.invalid',subject:'Unit',text:'body'};
  if(status<300)assert.equal(await api.sendMail(payload),undefined);else await assert.rejects(api.sendMail(payload),e=>e.message===`resend returned ${status}`);
  assert.equal(smtp,0);assert.equal(calls.length,1);const {url,options}=calls[0];
  assert.equal(url,'https://api.resend.com/emails');assert.equal(options.method,'POST');assert.equal(options.headers.authorization,'Bearer synthetic-provider-only');
  assert.deepEqual(JSON.parse(options.body),{from:`PDFMint <${api.recoverySender}>`,to:payload.to,subject:'Unit',text:'body'});assert.ok(options.signal instanceof AbortSignal);
});
test('mail mocked HTTP transport rejection is propagated without SMTP fallback',async()=>{
  const error=new Error('synthetic timeout');const api=load('mail.js',{nodemailer:{}},{process:{env:{RESEND_API_KEY:'synthetic'}},fetch:async()=>{throw error;}});
  await assert.rejects(api.sendMail({}),e=>e===error);
});
