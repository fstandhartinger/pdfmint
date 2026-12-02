'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { fixture } = require('./burst/api-fixture.cjs');

const api = fixture().api;
for (const [label, value, text] of [
  ['string', 'hello', 'hello'], ['zero', 0, '0'], ['false', false, 'false'],
  ['true', true, 'true'], ['empty', '', ''], ['unicode', '報告😀', '報告😀'],
  ['ampersand', '&', '&amp;'], ['less-than', '<', '&lt;'],
  ['greater-than', '>', '&gt;'], ['double-quote', '"', '&quot;'],
  ['single-quote', "'", '&#39;'], ['scalar-array', ['a', 'b'], 'a,b'],
]) {
  test(`template scalar ${label}`, () => {
    const out = api.fillTemplate('<p>{{value}}</p>', { value });
    assert.equal(out.html, `<p>${text}</p>`);
    assert.deepEqual(out.unresolved, []);
    assert.deepEqual(out.unprintable, []);
    assert.deepEqual(out.placeholders, [{ name: 'value', kind: 'scalar' }]);
  });
}
for (const [label, data] of [['missing', {}], ['null', { value: null }]]) {
  test(`template unresolved ${label} appears only once`, () => {
    const out = api.fillTemplate('{{value}} {{{value}}} {{value}}', data);
    assert.equal(out.html, '  ');
    assert.deepEqual(out.unresolved, ['value']);
    assert.equal(out.placeholders.length, 1);
  });
}
for (const [label, value, type] of [
  ['object', { nested: 1 }, 'object'],
  ['object-array', [{ nested: 1 }], 'array of objects'],
  ['nested-array', [['x']], 'array of objects'],
]) {
  test(`template unprintable ${label} is reported`, () => {
    const out = api.fillTemplate('{{value}} {{value}}', { value });
    assert.deepEqual(out.unprintable, [{ name: 'value', type }]);
    assert.deepEqual(out.unresolved, []);
  });
}
test('template triple braces retain markup', () => {
  const out = api.fillTemplate('{{{value}}}', { value: '<em>&</em>' });
  assert.equal(out.html, '<em>&</em>');
  assert.deepEqual(out.placeholders, [{ name: 'value', kind: 'raw' }]);
});
test('template escape false retains literal text for watermark rendering', () => {
  assert.equal(api.fillTemplate('{{value}}', { value: 'R&D' }, { escape: false }).html, 'R&D');
});
test('template dotted lookup follows nested objects', () => {
  const out = api.fillTemplate('{{customer.name}}:{{customer.address.city}}', {
    customer: { name: 'Ada', address: { city: 'Passau' } },
  });
  assert.equal(out.html, 'Ada:Passau');
  assert.deepEqual(out.unresolved, []);
});
test('template row scope falls back to root and keeps each row value', () => {
  const out = api.fillTemplate('{{#items}}{{name}}/{{currency}};{{/items}}', {
    currency: 'EUR', items: [{ name: 'first' }, { name: 'second', currency: 'USD' }],
  });
  assert.equal(out.html, 'first/EUR;second/USD;');
  assert.deepEqual(out.unresolved, []);
});
test('template dot renders scalar rows', () => {
  assert.equal(api.fillTemplate('{{#items}}[{{.}}]{{/items}}', { items: ['a', 2, false] }).html, '[a][2][false]');
});
for (const [label, value, visible] of [
  ['false', false, false], ['zero', 0, false], ['empty-string', '', false],
  ['empty-array', [], false], ['true', true, true], ['object', {}, true],
]) {
  test(`template normal and inverted section ${label}`, () => {
    const out = api.fillTemplate('{{#value}}yes{{/value}}{{^value}}no{{/value}}', { value });
    assert.equal(out.html, visible ? 'yes' : 'no');
    assert.deepEqual(out.unresolved, []);
  });
}
test('template absent section is unresolved and inverse displays fallback', () => {
  const out = api.fillTemplate('{{#items}}{{name}}{{/items}}{{^items}}empty{{/items}}', {});
  assert.equal(out.html, 'empty');
  assert.deepEqual(out.unresolved, ['items']);
});
for (const [field, value] of [
  ['headerHtml', '{{header}}'], ['headerTemplate', '{{header}}'],
  ['footerHtml', '{{footer}}'], ['footerTemplate', '{{footer}}'],
  ['watermark', '{{watermark}}'], ['watermark', { text: '{{watermark}}' }],
]) {
  test(`template placeholder discovery includes ${field} ${typeof value}`, () => {
    const out = api.templatePlaceholders('{{body}}', { [field]: value });
    assert.equal(out.length, 2);
    assert.equal(out[0].name, 'body');
    assert.equal(out[1].name, field.startsWith('header') ? 'header' : field.startsWith('footer') ? 'footer' : 'watermark');
  });
}
test('template discovery respects canonical header over alias', () => {
  assert.deepEqual(api.templatePlaceholders('', { headerHtml: '{{actual}}', headerTemplate: '{{unused}}' }), [{ name: 'actual', kind: 'scalar' }]);
});
test('template discovery deduplicates body, header and watermark fields', () => {
  assert.deepEqual(api.templatePlaceholders('{{x}}', { headerHtml: '{{x}}', watermark: '{{x}}' }), [{ name: 'x', kind: 'scalar' }]);
});
test('template usage data excludes inverse-only keys', () => {
  assert.deepEqual(api.templateUsageData(api.templatePlaceholders('{{^missing}}fallback{{/missing}}', {})), {});
});
test('template usage data supplies empty sections with an empty array', () => {
  assert.deepEqual(api.templateUsageData(api.templatePlaceholders('{{#items}}literal{{/items}}', {})), { items: [] });
});
test('template simple section usage example roundtrips without unresolved fields', () => {
  const source = '{{title}}{{#items}}{{name}}:{{quantity}}{{/items}}';
  const data = api.templateUsageData(api.templatePlaceholders(source, {}));
  assert.deepEqual(data, { title: 'value', items: [{ name: 'value', quantity: 'value' }] });
  assert.deepEqual(api.fillTemplate(source, data).unresolved, []);
});
test('BUG2-USAGE: dotted placeholder usage example roundtrips', () => {
  for (const source of ['{{customer.name}}', '{{customer.name}} {{customer.address.city}} {{total}}']) {
    const data = api.templateUsageData(api.templatePlaceholders(source, {}));
    assert.deepEqual(api.fillTemplate(source, data).unresolved, []);
  }
  assert.deepEqual(api.templateUsageData(api.templatePlaceholders('{{customer.name}}', {})), { customer: { name: 'value' } });
});
test('usage example never writes through __proto__, constructor or prototype', () => {
  for (const source of ['{{__proto__.polluted}}', '{{constructor.prototype.polluted}}', '{{a.__proto__.polluted}}']) {
    api.templateUsageData(api.templatePlaceholders(source, {}));
    assert.equal(({}).polluted, undefined, source);
  }
  assert.deepEqual(api.templateUsageData(api.templatePlaceholders('{{toString}}', {})), { toString: 'value' });
});
for (const name of ['', '_bad', '.bad', '-bad', ' leading', 'a/b', 'a\\b', '漢字', 'x'.repeat(65)]) {
  test(`template PUT invalid name ${JSON.stringify(name)}`, async () => {
    const h = fixture();
    await assert.rejects(h.invoke('put /templates/:name', { html: 'x' }, { params: { name } }), { code: 'invalid_template_name' });
    assert.equal(h.calls.db.length, 0);
  });
}
for (const html of [undefined, null, '', false, 1, [], {}]) {
  test(`template PUT missing/non-string html ${JSON.stringify(html)}`, async () => {
    const h = fixture();
    await assert.rejects(h.invoke('put /templates/:name', { html }, { params: { name: 'invoice' } }), { code: 'missing_content' });
    assert.equal(h.calls.db.length, 0);
  });
}
for (const options of [{ fromat: 'A4' }, { html: 'x' }, { data: {} }, { template: 'x' }]) {
  test(`template PUT unknown option ${Object.keys(options)[0]}`, async () => {
    const h = fixture();
    await assert.rejects(h.invoke('put /templates/:name', { html: 'x', options }, { params: { name: 'invoice' } }), { code: 'unknown_field' });
    assert.equal(h.calls.db.length, 0);
  });
}
for (const name of ['x', 'Invoice v2._-', 'x'.repeat(64)]) {
  test(`template PUT valid name length ${name.length}`, async () => {
    const h = fixture({ db: async () => ({ rows: [{ name, updated_at: 'synthetic-date' }] }) });
    const out = await h.invoke('put /templates/:name', { html: '{{title}}', options: { format: 'A5' } }, { params: { name } });
    assert.equal(out.body.template.name, name);
    assert.deepEqual(out.body.usage, { template: name, data: { title: 'value' } });
    assert.deepEqual(h.calls.db[0][1], [7, name, '{{title}}', '{"format":"A5"}']);
    assert.match(h.calls.db[0][0], /ON CONFLICT \(account_id, name\)/);
    assert.equal(h.calls.consume.length + h.calls.render.length, 0);
  });
}
for (const [html, allowed] of [['x'.repeat(2097152), true], ['é'.repeat(1048576), true], ['é'.repeat(1048576) + 'x', false]]) {
  test(`template PUT byte boundary ${Buffer.byteLength(html)}/${allowed}`, async () => {
    const h = fixture({ db: async () => ({ rows: [{ name: 'large' }] }) });
    const action = () => h.invoke('put /templates/:name', { html }, { params: { name: 'large' } });
    if (allowed) await action(); else await assert.rejects(action(), { code: 'template_too_large' });
    assert.equal(h.calls.db.length, allowed ? 1 : 0);
  });
}
test('template GET missing returns template_not_found', async () => {
  const h = fixture();
  await assert.rejects(h.invoke('get /templates/:name', {}, { params: { name: 'absent' } }), { code: 'template_not_found' });
  assert.deepEqual(h.calls.db[0][1], [7, 'absent']);
});
test('template GET returns source with a generated input shape', async () => {
  const row = { name: 'invoice', html: '{{#items}}{{description}}{{/items}}', options: { watermark: '{{stage}}' } };
  const h = fixture({ db: async () => ({ rows: [row] }) });
  const out = await h.invoke('get /templates/:name', {}, { params: { name: 'invoice' } });
  assert.equal(out.body.html, row.html);
  assert.deepEqual(out.body.usage.data, { items: [{ description: 'value' }], stage: 'value' });
  assert.deepEqual(h.calls.db[0][1], [7, 'invoice']);
});
test('template listing converts html length and scopes account', async () => {
  const h = fixture({ db: async () => ({ rows: [{ name: 'x', options: {}, html_bytes: '42', updated_at: 'date', html: 'not-listed' }] }) });
  const out = await h.invoke('get /templates');
  assert.deepEqual(out.body.templates, [{ name: 'x', options: {}, html_bytes: 42, updated_at: 'date' }]);
  assert.deepEqual(h.calls.db[0][1], [7]);
});
for (const rowCount of [0, 1]) {
  test(`template DELETE affected rows ${rowCount}`, async () => {
    const h = fixture({ db: async () => ({ rowCount }) });
    const action = () => h.invoke('delete /templates/:name', {}, { params: { name: 'invoice' } });
    if (rowCount) assert.deepEqual((await action()).body, { deleted: 'invoice' });
    else await assert.rejects(action(), { code: 'template_not_found' });
    assert.deepEqual(h.calls.db[0][1], [7, 'invoice']);
  });
}
for (const route of ['get /templates', 'get /templates/:name', 'put /templates/:name', 'delete /templates/:name']) {
  test(`template ${route} forwards database error`, async () => {
    const error = new Error('synthetic unavailable');
    const h = fixture({ db: async () => { throw error; } });
    await assert.rejects(h.invoke(route, { html: 'x' }, { params: { name: 'invoice' } }), e => e === error);
  });
}
