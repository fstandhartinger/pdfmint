'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { fixture } = require('./burst/api-fixture.cjs');
const { ApiError } = require('../src/errors');
const reject = async (f, route, body, code) => {
  await assert.rejects(f.invoke(route,body), (e)=>e.status===400 && e.code===code);
  assert.equal(f.calls.consume.length,0,'validation precedes credit reservation');
  assert.equal(f.calls.render.length,0,'invalid input never renders');
};
for(const endpoint of ['pdf','image']) {
  for(const body of [{},{html:''},{html:null},{markdown:''}]) {
    test(`request ${endpoint}: absent content ${JSON.stringify(body)}`, async()=>reject(fixture(),`post /${endpoint}`,body,'missing_content'));
  }
  for(const source of ['html','markdown','url']) for(const value of [false,3,[],{}]) {
    test(`request ${endpoint}: ${source} refuses ${JSON.stringify(value)}`, async()=>reject(fixture(),`post /${endpoint}`,{[source]:value},'invalid_option'));
  }
  for(const body of [{html:'x',markdown:'x'},{html:'x',url:'https://unit.invalid'},{markdown:'x',url:'https://unit.invalid'}]) {
    test(`request ${endpoint}: ambiguous ${Object.keys(body).join('+')}`, async()=>reject(fixture(),`post /${endpoint}`,body,'ambiguous_content'));
  }
  for(const field of [{strict:'maybe'},{timeout:999},{timeout:'NaN'},{output:'text'},{fromat:'A4'}]) {
    test(`request ${endpoint}: invalid options ${JSON.stringify(field)}`, async()=>reject(fixture(),`post /${endpoint}`,{html:'x',...field},field.fromat?'unknown_field':'invalid_option'));
  }
  test(`request ${endpoint}: strict unresolved content fails before charging`, async()=>reject(fixture(),`post /${endpoint}`,{html:'<p>{{missing}}</p>',strict:true},'unresolved_placeholders'));
  test(`request ${endpoint}: strict object placeholder fails before charging`, async()=>reject(fixture(),`post /${endpoint}`,{html:'<p>{{name}}</p>',data:{name:{}},strict:true},'invalid_placeholder_value'));
  test(`request ${endpoint}: rendering failure refunds exactly once`, async()=>{
    const error = new ApiError(504,'render_timeout','timed out');
    const f=fixture({renderError:error});
    await assert.rejects(f.invoke(`post /${endpoint}`,{html:'x'}),(e)=>e===error);
    assert.deepEqual(f.calls.consume,[[7,1]]);
    assert.deepEqual(f.calls.refund,[[7,1]]);
    const usage=f.calls.db.filter(([sql])=>/INSERT INTO usage_events/.test(sql));
    assert.equal(usage.length,1);
    assert.equal(usage[0][1][4],false);
  });
  test(`request ${endpoint}: strict blank output refunds exactly once`, async()=>{
    const f=fixture({content:{textChars:0,images:0,painted:0}});
    await assert.rejects(f.invoke(`post /${endpoint}`,{html:'<p></p>',strict:true}),{code:'blank_document'});
    assert.deepEqual(f.calls.refund,[[7,1]]);
  });
  for(const output of ['binary','base64','url']) {
    test(`request ${endpoint}: ${output} success produces response without refund`,async()=>{
      const f=fixture();
      const r=await f.invoke(`post /${endpoint}`,{html:'<p>报告</p>',output,filename:'report'});
      assert.equal(r.statusCode,200);
      assert.equal(f.calls.consume.length,1);
      assert.equal(f.calls.refund.length,0);
      assert.equal(f.calls.render[0].html,'<p>报告</p>');
      if(output==='binary')assert.equal(r.body,f.data);
      if(output==='base64')assert.deepEqual(Buffer.from(r.body.base64,'base64'),f.data);
      if(output==='url')assert.match(r.body.url,/^https:\/\/unit.invalid\/f\//);
    });
  }
}
for(const [html,limit,code] of [['ab',2,null],['é',2,null],['éa',2,'html_too_large'],['😀',3,'html_too_large']]) {
  test(`request pdf: UTF-8 byte limit ${JSON.stringify(html)} at ${limit}`,async()=>{
    const f=fixture({config:{maxHtmlBytes:limit}});
    if(code)await reject(f,'post /pdf',{html},code);
    else {await f.invoke('post /pdf',{html});assert.equal(f.calls.consume.length,1);}
  });
}
test('request pdf: large input refused without allocating a browser',async()=>{
  const f=fixture();
  await reject(f,'post /pdf',{html:'x'.repeat(10*1024*1024+1)},'html_too_large');
});
test('request pdf: wrapper options, flat override, timeout clamp and escaped data reach renderer',async()=>{
  const f=fixture();
  const r=await f.invoke('post /pdf',{html:'{{name}}',data:{name:'<报告>&'},timeout:999999,options:{landscape:true,format:'A5'},format:'Letter'});
  assert.equal(f.calls.render[0].options.format,'Letter');
  assert.equal(f.calls.render[0].options.landscape,true);
  assert.equal(f.calls.render[0].timeoutMs,120000);
  assert.equal(f.calls.render[0].html,'&lt;报告&gt;&amp;');
  assert.match(r.headers['X-PDFMint-Warning'],/120000/);
});
test('request pdf: cover and page range conflict fails before reservation',async()=>reject(fixture(),'post /pdf',{html:'x',coverHtml:'cover',pageRanges:'1'},'invalid_option'));
test('request pdf: asynchronous input validates before enqueue',async()=>reject(fixture(),'post /pdf',{html:[],async:true},'invalid_option'));
test('request pdf: asynchronous success reserves once, queues original options, and returns 202',async()=>{
  const f=fixture();
  const r=await f.invoke('post /pdf',{html:'x',async:true});
  assert.equal(r.statusCode,202);
  assert.equal(r.body.job_id,'job_unit');
  assert.equal(r.body.status_url,'https://unit.invalid/v1/jobs/job_unit');
  assert.deepEqual(f.calls.consume,[[7,1]]);
  assert.equal(f.calls.enqueue.length,1);
  assert.equal(f.calls.render.length,0);
});
test('request pdf: webhook validation error cannot spend credits',async()=>{
  const f=fixture({urlError:new ApiError(400,'invalid_url','fixture')});
  await reject(f,'post /pdf',{html:'x',webhookUrl:'bad'},'invalid_url');
});
for(const body of [{},{files:[]},{files:['one']},{files:'bad'},{files:[null,'a']},{files:[true,'a']}]) {
  test(`request merge: malformed input ${JSON.stringify(body)}`,async()=>reject(fixture(),'post /merge',body,'invalid_input'));
}
test('request merge: file count cap before decoding',async()=>reject(fixture(),'post /merge',{files:Array(51).fill('a')},'too_many_files'));
test('request merge: non-200 download fails before reservation',async()=>{
  const f=fixture({fetch:async()=>({ok:false,status:404})});
  await reject(f,'post /merge',{files:['https://unit.invalid/a','YQ==']},'download_failed');
  assert.equal(f.calls.fetch.length,1);
});
test('request merge: download exception is a documented input error',async()=>{
  const f=fixture({fetch:async()=>{throw new Error('fixture unavailable');}});
  await reject(f,'post /merge',{files:['https://unit.invalid/a','YQ==']},'download_failed');
});
for(const pageCounts of [[0,0],[1,0]]) {
  test(`request merge: strict empty contribution ${pageCounts}`,async()=>{
    const f=fixture({pageCounts});
    await assert.rejects(f.invoke('post /merge',{files:['YQ==','Yg=='],strict:true}),{code:'blank_document'});
    assert.deepEqual(f.calls.refund,[[7,1]]);
  });
}
for(const [ttl,expected] of [[undefined,60],[0,60],[-1,1],[1,1],[10081,10080],['bad',60],['30',30]]) {
  test(`storage: TTL clamp ${String(ttl)}`,async()=>{
    const f=fixture();
    const out=await f.api.storeFile(7,Buffer.from('abc'),'unit.pdf','application/pdf',ttl);
    assert.equal(out.expiresInMinutes,expected);
    assert.equal(f.calls.db[0][1][6],String(expected));
    assert.equal(f.calls.db[0][1][5],3);
    assert.match(out.path,/^\/f\/[\w-]{24}$/);
  });
}
test('storage: exact size allowed, one byte over rejected before writing',async()=>{
  const f=fixture({config:{maxStoredFileBytes:3}});
  await f.api.storeFile(7,Buffer.alloc(3),'unit.pdf','application/pdf',1);
  await assert.rejects(f.api.storeFile(7,Buffer.alloc(4),'unit.pdf','application/pdf',1),{status:400,code:'file_too_large'});
  assert.equal(f.calls.db.length,1);
});
test('request pdf: storage failure after rendering refunds once',async()=>{
  const f=fixture({db:async(sql)=>{if(/INSERT INTO files/.test(sql))throw new Error('storage offline');return {rows:[]};}});
  await assert.rejects(f.invoke('post /pdf',{html:'x',output:'url'}),/storage offline/);
  assert.deepEqual(f.calls.refund,[[7,1]]);
});
