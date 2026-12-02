'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const { load, clock, quiet, response, router } = require('./burst2/fixture.cjs');
const TOKEN = 'A'.repeat(43);
function fixture(opts = {}) {
  const c = clock(); const calls = { db:[], tx:[], send:[], hash:[], events:[] };
  const query = async (sql, params) => {
    calls.db.push({sql, params});
    if (opts.queryError) throw opts.queryError;
    return { rows: [{ used: opts.used ?? 1 }] };
  };
  const client = { query: async (sql, params) => {
    calls.tx.push({sql, params}); calls.events.push(sql.startsWith('SELECT') ? 'select' : sql.startsWith('DELETE') ? 'delete' : 'update');
    if (opts.txError) throw opts.txError;
    if (sql.startsWith('SELECT')) return { rows: opts.missing ? [] : [opts.account ?? {id: 17, email:'unit@example.invalid'}] };
    return { rows: [] };
  } };
  const send = async payload => { calls.send.push(payload); calls.events.push('send'); if (opts.sendError) throw opts.sendError; };
  const api = load('recovery.js', {
    './db': { query, tx: async fn => { calls.events.push('begin'); try { const out = await fn(client); calls.events.push('commit'); return out; } catch(e) { calls.events.push('rollback'); throw e; } } },
    './config': { config: { publicUrl:'https://unit.invalid' } },
    './mail': { sendMail: send, recoverySender:'noreply@example.invalid' },
    './formtoken': { issue: () => 'synthetic-form', check: () => opts.formValid ?? true },
    bcryptjs: { hash: async (...args) => { calls.hash.push(args); if(opts.hashError) throw opts.hashError; return 'synthetic-hash'; } },
  }, { Date:c.Date, console:quiet });
  return { api, calls, c };
}
for (const [label,email] of [['undefined',undefined],['null',null],['number',12],['object',{}],['empty',''],['missing-at','local.invalid'],['two-at','a@@b.invalid'],['no-domain','a@'],['no-local','@b.invalid'],['no-dot','a@localhost'],['leading-space',' a@b.invalid'],['trailing-space','a@b.invalid '],['newline','a\n@b.invalid'],['too-long','x'.repeat(244)+'@abc.invalid']]) {
  test(`recovery invalid email ${label} has no side effects`, async () => {
    const { api, calls } = fixture();
    await assert.rejects(api.forgot(email), e => e.status===400 && e.code==='invalid_email');
    assert.equal(calls.db.length + calls.tx.length + calls.send.length, 0);
  });
}
for (const email of ['Name@Example.Invalid','name+tag@example.invalid','ü@example.invalid']) {
  test(`recovery normalizes eligible email ${email}`, async () => {
    const {api,calls}=fixture(); await api.forgot(email,{product:'PDFMint'});
    assert.deepEqual(calls.tx[0].params,[email.toLowerCase()]);
    assert.match(calls.tx[0].sql,/quarantined_at IS NULL/);
    assert.match(calls.tx[0].sql,/FOR UPDATE/);
    assert.equal(calls.send.length,1);
  });
}
test('recovery token is hashed in database and fragment-only in mail', async () => {
  const {api,calls}=fixture(); await api.forgot('unit@example.invalid',{product:'PDFMint'});
  const mail=calls.send[0]; const token = /#token=([\w-]{43})/.exec(mail.text)[1];
  assert.equal(calls.tx[1].params[1],crypto.createHash('sha256').update(token).digest('hex'));
  assert.ok(!JSON.stringify(calls.db).includes('unit@example.invalid'));
  assert.ok(!calls.tx[1].params.includes(token));
  assert.equal(mail.subject,'Reset your PDFMint password');
  assert.deepEqual(calls.events,['begin','select','update','send','commit']);
});
for(const age of [0,1,59999,60000,60001]) {
  test(`recovery resend cooldown boundary ${age}`,async()=>{
    const now=Date.UTC(2026,11,2); const {api,calls}=fixture({account:{id:17,email:'unit@example.invalid',reset_requested_at:new Date(now-age)}});
    await api.forgot('unit@example.invalid',{product:'PDFMint'});
    assert.equal(calls.send.length,age<60000?0:1);
  });
}
test('recovery unknown account has same public answer as known account',async()=>{
  const absent=fixture({missing:true}), present=fixture();
  assert.deepEqual(await absent.api.forgot('unit@example.invalid'),await present.api.forgot('unit@example.invalid'));
  assert.equal(absent.calls.send.length,0);
});
for(const used of [3,4,20,21]) {
  test(`recovery silent limit at ${used}`,async()=>{
    const {api,calls}=fixture({used}); const out=await api.forgot('unit@example.invalid');
    assert.match(out.message,/If an account exists/);
    assert.equal(calls.send.length,used>3?0:1);
    assert.equal(calls.db.length,used>3?1:4);
  });
}
test('recovery global bucket can stop delivery independently',async()=>{
  let inserts=0; const c=clock(); let tx=0;
  const api=load('recovery.js',{'./db':{query:async sql=>({rows:[{used:sql.startsWith('INSERT')? (++inserts===1?1:21):0}]}),tx:async()=>{tx++;}},'./config':{config:{}},'./mail':{},'./formtoken':{},bcryptjs:{}},{Date:c.Date});
  assert.match((await api.forgot('x@example.invalid')).message,/If an account exists/);
  assert.equal(tx,0); assert.equal(inserts,2);
});
test('recovery provider failure rolls back but preserves public answer',async()=>{
  const fail=fixture({sendError:new Error('synthetic provider failure')}), good=fixture();
  assert.deepEqual(await fail.api.forgot('unit@example.invalid'),await good.api.forgot('unit@example.invalid'));
  assert.equal(fail.calls.events.at(-1),'rollback');
  assert.ok(!fail.calls.events.includes('commit'));
});
for(const field of ['queryError','txError']) test(`recovery propagates ${field}`,async()=>{
  const error=new Error(field); const {api}=fixture({[field]:error});
  await assert.rejects(api.forgot('unit@example.invalid'),e=>e===error);
});
for(const [label,token] of [['undefined',undefined],['null',null],['number',4],['short','A'.repeat(42)],['long','A'.repeat(44)],['space',' '.repeat(43)],['plus','+'.repeat(43)],['slash','/'.repeat(43)],['unicode','é'.repeat(43)]]) {
  test(`recovery reset invalid token ${label}`,async()=>{
    const {api,calls}=fixture(); await assert.rejects(api.reset(token,'password'),e=>e.code==='invalid_reset_token');
    assert.equal(calls.hash.length+calls.tx.length,0);
  });
}
for(const [label,password] of [['undefined',undefined],['null',null],['number',123],['empty',''],['short','1234567'],['ascii73','a'.repeat(73)],['utf8-74','é'.repeat(37)],['emoji76','😀'.repeat(19)]]) {
  test(`recovery reset invalid password ${label}`,async()=>{
    const {api,calls}=fixture(); await assert.rejects(api.reset(TOKEN,password),e=>e.code==='invalid_password');
    assert.equal(calls.hash.length+calls.tx.length,0);
  });
}
for(const password of ['12345678','a'.repeat(72),'é'.repeat(36),'😀'.repeat(18)]) {
  test(`recovery reset accepted password ${Buffer.byteLength(password)} bytes/${password.length} chars`,async()=>{
    const {api,calls}=fixture(); const out=await api.reset(TOKEN,password);
    assert.match(out.message,/password has been reset/);
    assert.deepEqual(calls.hash,[[password,10]]);
    assert.deepEqual(calls.tx[0].params,[api.digest(TOKEN)]);
    assert.match(calls.tx[0].sql,/reset_expires_at > now\(\).*FOR UPDATE/);
    assert.match(calls.tx[1].sql,/reset_token_hash = NULL, reset_expires_at = NULL/);
    assert.match(calls.tx[2].sql,/DELETE FROM sessions/);
    assert.deepEqual(calls.tx[2].params,[17]);
  });
}
test('recovery custom minimum length is applied',async()=>{
  const {api}=fixture(); await assert.rejects(api.reset(TOKEN,'12345678',12),e=>e.code==='invalid_password');
  await api.reset(TOKEN,'123456789012',12);
});
test('recovery expired/missing reset never updates password',async()=>{
  const {api,calls}=fixture({missing:true}); await assert.rejects(api.reset(TOKEN,'password'),e=>e.code==='invalid_reset_token');
  assert.equal(calls.tx.length,1); assert.equal(calls.events.at(-1),'rollback');
});
test('recovery hash failure never enters transaction',async()=>{
  const error=new Error('hash unavailable'); const {api,calls}=fixture({hashError:error});
  await assert.rejects(api.reset(TOKEN,'password'),e=>e===error); assert.equal(calls.tx.length,0);
});
for(const action of ['forgot-password','reset-password']) test(`recovery GET ${action} page and headers`,()=>{
  const {api,calls}=fixture(); const {app,routes}=router(); api.install(app,{product:'PDFMint',shell:(title,body)=>title+body,minLength:12});
  const res=response(); routes.get(`get /${action}`)({},res);
  assert.equal(res.headers['Cache-Control'],'no-store'); assert.equal(res.headers['Referrer-Policy'],'no-referrer');
  assert.equal(res.contentType,'html'); assert.ok(res.body.includes(action)); assert.equal(calls.db.length,0);
  if(action==='reset-password') { assert.match(res.body,/minlength="12"/); assert.match(res.body,/history.replaceState/); }
});
for(const [apiPath,website,formValid,expectedCalls] of [[false,'trap',true,1],[false,'',false,1],[true,'trap',true,1],[true,'',false,3]]) {
  test(`recovery forgot route gate api=${apiPath} trap=${!!website} form=${formValid}`,async()=>{
    const {api,calls}=fixture({formValid,missing:true}); const {app,routes}=router();
    api.install(app,{product:'PDFMint',shell:(_title,body)=>body}); const res=response(); let error;
    const path=(apiPath?'/v1':'')+'/forgot-password';
    await routes.get(`post ${path}`)({ip:'192.0.2.1',path,body:{email:'unit@example.invalid',website}},res,e=>{error=e;});
    assert.equal(error,undefined); assert.equal(res.statusCode,202);
    assert.equal(calls.db.filter(c=>c.sql.startsWith('INSERT')).length,expectedCalls);
  });
}
test('recovery IP cap forwards 429 without sending mail',async()=>{
  const {api,calls}=fixture({used:6}); const {app,routes}=router(); api.install(app,{product:'PDFMint',shell:()=>''}); let error;
  await routes.get('post /v1/forgot-password')({ip:'192.0.2.1',path:'/v1/forgot-password',body:{}},response(),e=>{error=e;});
  assert.equal(error.code,'rate_limited'); assert.equal(calls.send.length,0);
});
test('recovery API reset returns success and does not apply the forgot form gate', async () => {
  const { api, calls } = fixture({ formValid: false }); const { app, routes } = router();
  api.install(app, { product: 'PDFMint', shell: (_title, body) => body });
  const res = response(); let error;
  await routes.get('post /v1/reset-password')({ ip: '192.0.2.1', path: '/v1/reset-password', body: { token: TOKEN, password: 'password' } }, res, e => { error = e; });
  assert.equal(error, undefined); assert.equal(res.statusCode, 200);
  assert.match(res.body.message, /password has been reset/); assert.equal(calls.hash.length, 1);
});
test('recovery HTML reset returns a sign-in link', async () => {
  const { api } = fixture(); const { app, routes } = router();
  api.install(app, { product: 'PDFMint', shell: (title, body) => title + body });
  const res = response(); let error;
  await routes.get('post /reset-password')({ ip: '192.0.2.1', path: '/reset-password', body: { token: TOKEN, password: 'password' } }, res, e => { error = e; });
  assert.equal(error, undefined); assert.equal(res.contentType, 'html');
  assert.match(res.body, /Password reset/); assert.match(res.body, /href="\/login"/);
});
