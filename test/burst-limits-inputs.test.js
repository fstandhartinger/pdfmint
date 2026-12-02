'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { load, clock, timers } = require('./burst/harness.cjs');
const { markdownToHtml } = require('../src/markdown');
function rateFixture() {
  const time=clock();const schedule=timers();
  const rate=load('ratelimit.js',{}, {Date:time.Date,...schedule});
  return {rate,time,schedule};
}
test('limit: exact documented burst succeeds; next request includes retry time',()=>{
  const {rate}=rateFixture();
  for(let i=0;i<30;i++)assert.deepEqual(rate.take('one'),{ok:true,remaining:29-i});
  assert.deepEqual(rate.take('one'),{ok:false,retryAfterSeconds:1,remaining:0});
});
test('limit: buckets are isolated by account',()=>{
  const {rate}=rateFixture();
  for(let i=0;i<30;i++)rate.take('one');
  assert.equal(rate.take('one').ok,false);
  assert.deepEqual(rate.take('two'),{ok:true,remaining:29});
});
for(const [elapsed,ok,remaining] of [[499,false,0],[500,true,0],[1000,true,1],[60000,true,29]]) {
  test(`limit: refill after ${elapsed} ms`,()=>{
    const {rate,time}=rateFixture();
    for(let i=0;i<30;i++)rate.take('one');
    time.advance(elapsed);
    const out=rate.take('one');
    assert.equal(out.ok,ok);assert.equal(out.remaining,remaining);
  });
}
test('limit: idle buckets are removed by cleanup callback',()=>{
  const {rate,time,schedule}=rateFixture();rate.take('one');
  time.advance(3600001);schedule.intervals[0].fn();
  assert.deepEqual(rate.take('one'),{ok:true,remaining:29});
});
test('limit: anonymous middleware calls next without consuming or adding headers',()=>{
  const {rate}=rateFixture();let next=0;
  rate.rateLimit({}, {set:()=>assert.fail('anonymous rate headers')},()=>{next++;});
  assert.equal(next,1);
});
test('limit: middleware emits documented 429 and retry headers',()=>{
  const {rate}=rateFixture();
  const headers={};const res={set:(name,value)=>typeof name==='object'?Object.assign(headers,name):headers[name]=value};
  const req={account:{id:7}};let error;
  for(let i=0;i<31;i++)rate.rateLimit(req,res,(e)=>{error=e;});
  assert.equal(error.status,429);assert.equal(error.code,'rate_limited');
  assert.equal(headers['Retry-After'],'1');
  assert.equal(headers['X-RateLimit-Burst'],'30');
  assert.equal(headers['X-RateLimit-Limit'],'120');
  assert.equal(headers['X-RateLimit-Remaining'],'0');
});
for(const [source,pattern] of [
  ['',/<div class="pdfmint-md"><\/div>/],
  ['# 报告 😀',/<h1>报告 😀<\/h1>/],
  ['café\r\n\r\nnaïve',/<p>café<\/p>\s*<p>naïve<\/p>/],
  ['```txt\n<a>&\n```',/&lt;a&gt;&amp;/],
  ['| a | b |\n|---|---:|\n|x|1|',/<td align="right">1<\/td>/],
  ['- [x] done',/<input(?=[^>]*type="checkbox")(?=[^>]*checked)[^>]*>/],
  ['[broken link',/\[broken link/],
  ['\ufeff# Title',/<p>\ufeff# Title<\/p>/],
]) {
  test(`markdown: parse ${JSON.stringify(source)}`,()=>{
    const html=markdownToHtml(source);
    assert.match(html,pattern);
    assert.match(html,/<meta charset="utf-8">/);
    assert.doesNotMatch(html,/fonts.googleapis.com/);
  });
}
test('markdown: title escapes markup and stylesheet is included literally',()=>{
  const html=markdownToHtml('unit',{title:'<>&"\'',css:'.unit{color:red}'});
  assert.match(html,/<title>&lt;&gt;&amp;&quot;&#39;<\/title>/);
  assert.ok(html.includes('.unit{color:red}'));
});
test('markdown: font family URL encoding does not emit a second HTML attribute',()=>{
  const html=markdownToHtml('unit',{googleFonts:'Inter:wght@400;700"&other=x'});
  assert.match(html,/Inter:wght@400;700%22%26other%3Dx/);
});
function netFixture(reply,config={}) {
  const calls=[];
  const api=load('net.js',{
    'node:dns':{promises:{lookup:async(...args)=>{calls.push(args);if(reply instanceof Error)throw reply;return reply;}}},
    './config':{config:{allowPrivateNetwork:false,...config}},
  });
  return {...api,calls};
}
for(const address of ['127.0.0.1','10.1.2.3','172.16.0.1','172.31.255.255','192.168.1.1','169.254.1.1','100.64.0.1','100.127.255.255','0.0.0.0','224.0.0.1','::1','::','fc00::1','fd00::1','fe80::1','::ffff:127.0.0.1','not an address']) {
  test(`URL input: classified local or invalid address ${address}`,()=>assert.equal(netFixture([]).isPrivateAddress(address),true));
}
for(const address of ['172.15.255.255','172.32.0.1','100.63.255.255','100.128.0.1','8.8.8.8','2606:4700:4700::1111']) {
  test(`URL input: public address boundary ${address}`,()=>assert.equal(netFixture([]).isPrivateAddress(address),false));
}
for(const url of ['garbage','/relative','',null]) {
  test(`URL input: malformed ${JSON.stringify(url)}`,async()=>{
    const f=netFixture([]);await assert.rejects(f.assertPublicUrl(url),{status:400,code:'invalid_url'});
    assert.equal(f.calls.length,0);
  });
}
for(const scheme of ['file:///tmp/unit','data:text/plain,unit','ftp://unit.invalid/']) {
  test(`URL input: unsupported protocol ${scheme.split(':')[0]}`,async()=>{
    const f=netFixture([]);await assert.rejects(f.assertPublicUrl(scheme),{code:'unsupported_url_scheme'});
    assert.equal(f.calls.length,0);
  });
}
for(const addresses of [[],[{address:'10.0.0.1'}],[{address:'8.8.8.8'},{address:'127.0.0.1'}]]) {
  test(`URL input: refused DNS answer set ${JSON.stringify(addresses)}`,async()=>{
    const f=netFixture(addresses);
    await assert.rejects(f.assertPublicUrl('https://unit.invalid/'),{code:'private_address_blocked'});
    assert.deepEqual(f.calls,[['unit.invalid',{all:true}]]);
  });
}
test('URL input: resolver failure gives stable error',async()=>{
  const f=netFixture(new Error('fixture DNS failure'));
  await assert.rejects(f.assertPublicUrl('https://unit.invalid/'),{code:'dns_failed'});
});
test('URL input: public resolver response preserves unicode path and query',async()=>{
  const f=netFixture([{address:'8.8.8.8'}]);
  const result=await f.assertPublicUrl('https://unit.invalid/报告?q=café');
  assert.equal(decodeURI(result.pathname),'/报告');
  assert.equal(result.searchParams.get('q'),'café');
});
for(const url of ['https://localhost/','https://metadata.google.internal/','https://127.0.0.1/','https://[::1]/']) {
  test(`URL input: named or literal local address ${url}`,async()=>{
    const f=netFixture([]);await assert.rejects(f.assertPublicUrl(url,'webhookUrl'),(e)=>e.code==='private_address_blocked'&&e.hint.includes('webhook'));
    assert.equal(f.calls.length,0);
  });
}
