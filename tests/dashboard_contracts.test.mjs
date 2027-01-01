import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import vm from 'node:vm';

const html = readFileSync(new URL('../index.html', import.meta.url), 'utf8');

function declaration(source, name) {
  const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const match = source.match(new RegExp(`^(?:function ${escaped}\\b|const ${escaped}\\s*=).*$`, 'm'));
  assert.ok(match, `${name} declaration exists`);
  return match[0];
}

function aggregate(rows, keys) {
  const context = {};
  const code = [
    declaration(html, 'statsContentNumber'),
    declaration(html, 'ciFmt'),
    declaration(html, 'ciAggregate'),
    declaration(html, 'ciAggregateLabel'),
    `globalThis.result = ciAggregate(${JSON.stringify(rows)}, ${JSON.stringify(keys)});`,
    'globalThis.label = ciAggregateLabel(result);',
  ].join('\n');
  vm.runInNewContext(code, context);
  return context;
}

test('partial counts stay visibly partial and blank strings stay unavailable', () => {
  const rows = [
    { views: 5, likes: 2, comments: null, shares: 0 },
    { views: '', likes: 1, comments: 1, shares: null },
  ];
  const views = aggregate(rows, ['views']);
  assert.equal(views.result.value, 5);
  assert.equal(views.result.returned, 1);
  assert.equal(views.result.expected, 2);
  assert.equal(views.label, 'Partial · 5');

  const engagement = aggregate(rows, ['likes', 'comments', 'shares']);
  assert.equal(engagement.result.value, 4);
  assert.equal(engagement.result.returned, 4);
  assert.equal(engagement.result.expected, 6);
  assert.equal(engagement.label, 'Partial · 4');
});

test('complete zero counts remain zero and wholly unavailable counts stay unavailable', () => {
  const zero = aggregate([{ views: 0 }, { views: '0' }], ['views']);
  assert.equal(zero.result.complete, true);
  assert.equal(zero.label, '0');

  const missing = aggregate([{ views: null }, { views: '' }], ['views']);
  assert.equal(missing.result.value, null);
  assert.equal(missing.label, 'Not returned');
});

test('content rows expose the metric scope for each platform', () => {
  assert.match(html, /scope:'Lifetime item counters'/);
  assert.match(html, /scope:'Selected-period Analytics'/);
  assert.match(html, /scope:'Lifetime cumulative'/);
  assert.match(html, /<th>Metric scope<\/th>/);
});
