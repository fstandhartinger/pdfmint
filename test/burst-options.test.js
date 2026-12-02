'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const o = require('../src/options');
const invalid = (fn) => assert.throws(fn, (e) => e.status === 400 && e.code === 'invalid_option');

for (const format of o.FORMATS) {
  test(`options: canonical paper size ${format} from mixed case and whitespace`, () => {
    const result = o.normalisePdfOptions({ format: ` ${format.toLowerCase()} ` });
    assert.equal(result.format, format);
    const portrait = o.pageSizeMm(result);
    const landscape = o.pageSizeMm({ ...result, landscape: true });
    assert.equal(portrait.widthMm, landscape.heightMm);
    assert.equal(portrait.heightMm, landscape.widthMm);
  });
}
for (const [value, expected] of [[true,true],[false,false],['true',true],['false',false],[1,true],[0,false],['1',true],['0',false],[null,false],['',false],[undefined,false]]) {
  test(`options: boolean representation ${JSON.stringify(value)}`, () => {
    for (const field of ['landscape', 'printBackground', 'preferCssPageSize', 'tagged', 'outline']) {
      assert.equal(o.normalisePdfOptions({ [field]: value })[field === 'preferCssPageSize' ? 'preferCSSPageSize' : field], value == null || value === '' ? ['printBackground', 'tagged'].includes(field) : expected);
    }
  });
}
for (const value of ['TRUE','yes','no',2,-1,[],{},' false ']) {
  test(`options: malformed boolean ${JSON.stringify(value)}`, () => invalid(() => o.normalisePdfOptions({ landscape: value })));
}
for (const [value, expected] of [[0,'0px'],[12,'12px'],[-3,'-3px'],['12','12px'],[' 2.5cm ','2.5cm'],['1IN','1IN'],['12pt','12pt'],['2pc','2pc'],[null,undefined],['',undefined]]) {
  test(`options: CSS length ${JSON.stringify(value)}`, () => assert.equal(o.asLength(value, 'width'), expected));
}
for (const value of [Infinity,-Infinity,NaN,'auto','calc(2cm)','1em','1%','１２mm','1e3','1.2.3','<p>',{},true]) {
  test(`options: malformed length ${String(value)}`, () => invalid(() => o.asLength(value, 'width')));
}
for (const [unit, value] of [['mm',25.4],['cm',2.54],['in',1],['pt',72],['pc',6],['px',96]]) {
  test(`options: equivalent physical length in ${unit}`, () => assert.ok(Math.abs(o.toMm(`${value}${unit}`) - 25.4) < 1e-8));
}
for (const value of ['1','1-3','1-','-5','1,,3',' 1 - 3 , 5 ','0001-0003']) {
  test(`options: accepted page range ${JSON.stringify(value)}`, () => assert.equal(o.validatePageRanges(value), value.trim()));
}
for (const value of ['0','0-2','1-0','3-1','-','a','1;2','1.5',',,,','1--3','-1-2','一','1/3']) {
  test(`options: malformed page range ${value}`, () => invalid(() => o.validatePageRanges(value)));
}
for (const value of [0.09,2.01,-1,'bad',Infinity,null]) {
  test(`options: scale outside Chromium limits ${String(value)}`, () => invalid(() => o.normalisePdfOptions({ scale: value })));
}
for (const value of [0.1,1,2,'1.5']) {
  test(`options: scale boundary ${value}`, () => assert.equal(o.normalisePdfOptions({ scale: value }).scale, Number(value)));
}
for (const value of [false,3,[],{},true]) {
  test(`options: non-string cover ${JSON.stringify(value)}`, () => invalid(() => o.normalisePdfOptions({ coverHtml: value })));
}
test('options: custom size wins and emits one warning without mutating input', () => {
  const input = { format: 'Letter', width: '100mm', height: '200mm', margin: { top: '9mm' } };
  const original = structuredClone(input);
  const result = o.normalisePdfOptions(input);
  assert.equal(result.format, undefined);
  assert.equal(result.warnings.length, 1);
  assert.deepEqual(o.pageSizeMm(result), { widthMm: 100, heightMm: 200 });
  assert.deepEqual(input, original);
});
for (const input of [{width:'10mm'},{height:'20mm'},{format:'nonsense'},{mediaType:'speech'},{margin:true}]) {
  test(`options: reject incomplete or unsupported settings ${JSON.stringify(input)}`, () => invalid(() => o.normalisePdfOptions(input)));
}
test('options: header and cover reserve independent margins', () => {
  const result = o.normalisePdfOptions({ margin: 0, headerHtml:'<b>报告</b>', coverHtml:'<h1>Cover</h1>' });
  assert.equal(result.margin.top, '15mm');
  assert.equal(result.coverMargin.top, '0px');
  assert.match(result.headerTemplate, /报告/);
  assert.match(result.headerTemplate, /padding:0 12mm 0 12mm/);
  assert.equal(result.hasHeader, true);
  assert.equal(result.hasFooter, false);
});
test('options: all page-number placeholders and custom footer priority', () => {
  const numbered = o.normalisePdfOptions({ pageNumbers:'{page}/{total} {date} {title} {url}' });
  for (const c of ['pageNumber','totalPages','date','title','url']) assert.ok(numbered.footerTemplate.includes(`class="${c}"`));
  assert.match(o.normalisePdfOptions({ pageNumbers:true,footerHtml:'CUSTOM' }).footerTemplate, /CUSTOM/);
});
test('options: explicit CSS spelling overrides legacy spelling', () => {
  assert.equal(o.normalisePdfOptions({ preferCssPageSize:false, preferCSSPageSize:true }).preferCSSPageSize, false);
});
