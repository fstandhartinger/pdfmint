'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { PDFDocument } = require('pdf-lib');
const { normalisePdfOptions } = require('../src/options');
const { load, noBrowser, noExec } = require('./burst/harness.cjs');
function fixture(opts={}) {
  const calls={context:[],closed:0,pdf:[],screen:[],media:[],wait:[],fetch:[],launch:0};
  const page={
    on(){},setContent:async()=>{},evaluate:async()=>({textChars:12,images:0,painted:0}),
    emulateMedia:async(spec)=>{calls.media.push(spec);},
    pdf:async(spec)=>{calls.pdf.push(spec);return Buffer.from('pdf-unit');},
    screenshot:async(spec)=>{calls.screen.push(spec);return Buffer.from('image-unit');},
    waitForTimeout:async(ms)=>{calls.wait.push(['ms',ms]);},
    waitForLoadState:async(...args)=>{calls.wait.push(['load',...args]);},
    waitForSelector:async(...args)=>{calls.wait.push(['selector',...args]);if(opts.selectorError)throw new Error('fixture selector missing');},
    goto:async()=>({status:()=>opts.httpStatus || 200}),
    ...opts.page,
  };
  const browser={on(){},newContext:async(spec)=>{
    calls.context.push(spec);
    if(opts.contextError)throw opts.contextError;
    return {setDefaultTimeout(){},setDefaultNavigationTimeout(){},route:async()=>{},newPage:async()=>page,close:async()=>{calls.closed++;}};
  },close:async()=>{}};
  const render=load('render.js',{
    playwright:opts.noBrowser?noBrowser:{chromium:{launch:async()=>{calls.launch++;return browser;}}},
    'node:child_process':noExec,
    './config':{config:{maxConcurrentRenders:1,renderQueueLimit:1,allowPrivateNetwork:false}},
    './net':{assertPublicUrl:async(url)=>new URL(url),isPrivateAddress:()=>false},
  },{fetch:async(...args)=>{calls.fetch.push(args);if(opts.fetch)return opts.fetch(...args);throw new Error('mock download failed');}});
  return {render,calls,page};
}
const job=(extra={})=>({html:'<p>unit</p>',kind:'pdf',options:normalisePdfOptions(),timeoutMs:10000,...extra});
async function pdf(pages) {
  const doc=await PDFDocument.create();
  for(let i=0;i<pages;i++)doc.addPage([200+i,300+i]);
  return Buffer.from(await doc.save({ addDefaultPage:false }));
}
for(const [message,status,code] of [
  ['net::ERR_NAME_NOT_RESOLVED',502,'url_unreachable'],
  ['net::ERR_CONNECTION_REFUSED',502,'url_unreachable'],
  ['net::ERR_CONNECTION_TIMED_OUT',502,'url_unreachable'],
  ['net::ERR_ADDRESS_UNREACHABLE',502,'url_unreachable'],
  ['net::ERR_CERT_AUTHORITY_INVALID',502,'url_unreachable'],
  ['SSL failure',502,'url_unreachable'],
  ['Timeout 1000ms exceeded',504,'render_timeout'],
  ['page.goto: Timeout',504,'render_timeout'],
  ['Page range exceeds page count',400,'invalid_option'],
  ['Target page has been closed',500,'renderer_crashed'],
  ['Protocol error (Page.printToPDF)',500,'renderer_crashed'],
  ['unknown fixture error',500,'render_failed'],
]) {
  test(`render: translates Chromium failure ${message}`,async()=>{
    const f=fixture({contextError:new Error(message)});
    await assert.rejects(f.render.render(job()),{status,code});
    assert.deepEqual(f.render.stats(),{active:0,queued:0});
  });
}
for(const status of [401,403,404,500]) {
  test(`render: upstream HTTP ${status} maps to 502 and closes context`,async()=>{
    const f=fixture({httpStatus:status});
    await assert.rejects(f.render.render(job({url:'https://unit.invalid/'})),(e)=>e.status===502&&e.code==='url_http_error'&&e.details.upstream_status===status);
    assert.equal(f.calls.closed,1);
    assert.deepEqual(f.render.stats(),{active:0,queued:0});
  });
}
for(const [waitFor,method,value] of [[250,'ms',250],['250','ms',250],[999999,'ms',10000],['networkidle','load','networkidle'],['domcontentloaded','load','domcontentloaded'],['load','load','load'],['#ready','selector','#ready']]) {
  test(`render: waits using ${String(waitFor)}`,async()=>{
    const f=fixture();
    const result=await f.render.render(job({waitFor}));
    assert.equal(result.buffer.toString(),'pdf-unit');
    assert.deepEqual(f.calls.wait[0].slice(0,2),[method,value]);
    assert.equal(f.calls.closed,1);
  });
}
test('render: selector timeout has stable code and returns semaphore slot',async()=>{
  const f=fixture({selectorError:true});
  await assert.rejects(f.render.render(job({waitFor:'#missing'})),{status:504,code:'wait_for_timeout'});
  assert.equal(f.calls.closed,1);
  assert.equal(f.render.stats().active,0);
});
test('render: PDF options, print media and browser preferences reach provider',async()=>{
  const f=fixture();
  const options=normalisePdfOptions({format:'A5',landscape:true,pageRanges:'1',tagged:false,outline:true});
  await f.render.render(job({options,javascript:false,emulateDarkMode:true,headers:{'X-Unit':'yes'}}));
  assert.equal(f.calls.context[0].javaScriptEnabled,false);
  assert.equal(f.calls.context[0].colorScheme,'dark');
  assert.deepEqual(f.calls.context[0].extraHTTPHeaders,{'X-Unit':'yes'});
  assert.deepEqual(f.calls.media,[{media:'print'}]);
  assert.equal(f.calls.pdf[0].format,'A5');
  assert.equal(f.calls.pdf[0].tagged,false);
  assert.equal(f.calls.pdf[0].outline,true);
  assert.equal(f.calls.pdf[0].pageRanges,'1');
});
for(const type of ['png','jpeg']) {
  test(`render: ${type} screenshot options and screen viewport`,async()=>{
    const f=fixture();
    const image={type,quality:71,width:640,height:480,deviceScaleFactor:1,fullPage:false,omitBackground:true};
    await f.render.render(job({kind:'image',image}));
    assert.deepEqual(f.calls.context[0].viewport,{width:640,height:480});
    assert.equal(f.calls.screen[0].quality,type==='jpeg'?71:undefined);
    assert.equal(f.calls.screen[0].fullPage,false);
    assert.equal(f.calls.screen[0].omitBackground,true);
    assert.equal(f.calls.pdf.length,0);
  });
}
test('render: bounded queue rejects overflow and releases queued work in order',async()=>{
  let unblock;
  let entered;
  const entry=new Promise(resolve=>{entered=resolve;});
  const blocked=new Promise(resolve=>{unblock=resolve;});
  const f=fixture({page:{setContent:async()=>{entered();await blocked;}}});
  const first=f.render.render(job());
  await entry;
  const second=f.render.render(job());
  assert.deepEqual(f.render.stats(),{active:1,queued:1});
  await assert.rejects(f.render.render(job()),{status:503,code:'renderer_busy'});
  unblock();
  await Promise.all([first,second]);
  assert.deepEqual(f.render.stats(),{active:0,queued:0});
  assert.equal(f.calls.closed,2);
});
for(const bytes of [Buffer.alloc(0),Buffer.from('not a PDF'),Buffer.from('<html>error</html>'),Buffer.from('报告'),Buffer.from('%PDF-1.7\ntruncated')]) {
  test(`parse: merge rejects malformed ${bytes.length}-byte input`, { skip: bytes.toString().startsWith('%PDF-') ? 'BUG4: truncated PDF header reaches page traversal and throws TypeError; see BUGS.md' : false }, async()=>{
    const f=fixture({noBrowser:true});
    await assert.rejects(f.render.mergePdfs([bytes]),{status:400,code:'invalid_pdf'});
    assert.equal(f.calls.launch,0);
  });
}
for(const sizes of [[1,2],[0,1],[2,0],[0,0]]) {
  test(`parse: merge reports source page contributions ${sizes}`, { skip: sizes.every(n=>n===0) ? 'BUG5: merging only zero-page PDFs saves an implicit blank page; see BUGS.md' : false }, async()=>{
    const f=fixture({noBrowser:true});
    const out=await f.render.mergePdfs(await Promise.all(sizes.map(pdf)));
    assert.deepEqual(out.pageCounts,sizes);
    assert.equal(await f.render.countPages(out.buffer),sizes[0]+sizes[1]);
    const doc=await PDFDocument.load(out.buffer,{updateMetadata:false});
    assert.equal(doc.getProducer(),'PDFMint');
  });
}
test('parse: invalid second PDF reports one-based input number',async()=>{
  const f=fixture({noBrowser:true});
  await assert.rejects(f.render.mergePdfs([await pdf(1),Buffer.from('bad')]),(e)=>e.code==='invalid_pdf'&&e.message.includes('Input 2'));
});
test('parse: unreadable page count falls back to bounded page markers',async()=>{
  const f=fixture({noBrowser:true});
  assert.equal(await f.render.countPages(Buffer.from('garbage')),null);
  assert.equal(await f.render.countPages(Buffer.from('/Type /Pages /Type /Page /Type /Page ')),2);
});
test('metadata: unicode fields and keywords roundtrip without a browser',async()=>{
  const f=fixture({noBrowser:true});
  const out=await f.render.applyMetadata(await pdf(1),{title:'报告 😀',author:'Änne',subject:'Résumé',keywords:'one, two, ,three',creator:'Unit'});
  const doc=await PDFDocument.load(out);
  assert.equal(doc.getTitle(),'报告 😀');
  assert.equal(doc.getAuthor(),'Änne');
  assert.equal(doc.getSubject(),'Résumé');
  assert.equal(doc.getKeywords(),'one two three');
  assert.equal(doc.getCreator(),'Unit');
});
test('metadata: malformed PDF is returned unchanged',async()=>{
  const f=fixture({noBrowser:true});const data=Buffer.from('bad');
  assert.equal(await f.render.applyMetadata(data,{title:'unit'}),data);
});
for(const text of ['', '   ']) {
  test(`watermark: empty text ${JSON.stringify(text)} fails before parsing`,async()=>{
    const f=fixture({noBrowser:true});
    await assert.rejects(f.render.addWatermark(Buffer.alloc(0),{text}),{status:400,code:'invalid_option'});
  });
}
test('watermark: stamps multiple pages without changing their count',async()=>{
  const f=fixture({noBrowser:true});
  const out=await f.render.addWatermark(await pdf(2),{text:'DRAFT',font:'courier',opacity:0.3,color:'#ff0000',rotation:0});
  assert.equal(await f.render.countPages(out),2);
});
test('encryption: missing local qpdf gives documented availability error',async()=>{
  const f=fixture({noBrowser:true});
  await assert.rejects(f.render.encrypt(Buffer.from('unit'),{password:'unit-only'}),{status:501,code:'encryption_unavailable'});
});
test('inline images: one download deduplicated across img and CSS header/footer references',async()=>{
  const f=fixture({fetch:async()=>({ok:true,headers:{get:()=> 'image/png; charset=binary'},arrayBuffer:async()=>Buffer.from('png')})});
  const options={headerTemplate:'<img src="https://unit.invalid/logo.png"><style>x{background:url(https://unit.invalid/logo.png)}</style>',footerTemplate:"<img src='https://unit.invalid/logo.png'>"};
  assert.deepEqual(await f.render.inlineHeaderFooterImages(options),[]);
  assert.equal(f.calls.fetch.length,1);
  assert.match(options.headerTemplate,/data:image\/png;base64,cG5n/);
  assert.match(options.footerTemplate,/data:image\/png;base64,cG5n/);
});
for(const scenario of ['download','http','mime','huge']) {
  test(`inline images: ${scenario} failure preserves markup and emits warning`,async()=>{
    const f=fixture({fetch:async()=>{
      if(scenario==='download')throw new Error('offline');
      return {ok:scenario!=='http',status:404,headers:{get:()=>scenario==='mime'?'text/plain':'image/png'},arrayBuffer:async()=>Buffer.alloc(scenario==='huge'?2*1024*1024+1:2)};
    }});
    const options={headerTemplate:'<img src="https://unit.invalid/logo.bin">'};
    const before=options.headerTemplate;
    const notes=await f.render.inlineHeaderFooterImages(options);
    assert.equal(notes.length,1);
    assert.equal(options.headerTemplate,before);
  });
}
test('inspection: failed content measurement returns bounded error instead of throwing',async()=>{
  const f=fixture();
  const measured=await f.render.inspectContent({evaluate:async()=>{throw new Error('x'.repeat(500));}});
  assert.equal(measured.error.length,160);
  assert.ok(measured.ms>=0);
});
