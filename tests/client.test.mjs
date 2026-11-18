import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

function load(source) {
  const registrations = [];
  const context = { window: { __ModuleLoader__: { load(value) { registrations.push(value); } } } };
  vm.runInNewContext(source, context, { timeout: 1000 });
  assert.equal(registrations.length, 1);
  return registrations[0];
}

for (const path of ['../src/client.js', '../lib/client.js']) {
  test(`the ${path} client keeps the settings contribution isolated`, () => {
    const source = readFileSync(new URL(path, import.meta.url), 'utf8');
    const registration = load(source);
    assert.equal(registration.id, 'dsh-auto-review-plus');
    assert.equal(source.includes('data-auto-review-plus-settings'), false);
    const exported = registration.factory(() => assert.fail('the isolated client must not import services'));
    assert.equal(exported.name, 'auto-review-plus-ui-isolated');
    assert.equal(typeof exported.apply, 'function');
    const ctx = new Proxy({}, { get(_target, key) { assert.fail(`unexpected client service access: ${String(key)}`); } });
    assert.equal(exported.apply(ctx), undefined);
  });
}

test('the published client entry resolves to the isolated build output', () => {
  const manifest = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
  assert.equal(manifest.exports['./client'], './lib/client.js');
  assert.equal(readFileSync(new URL('../src/client.js', import.meta.url), 'utf8'),
    readFileSync(new URL('../lib/client.js', import.meta.url), 'utf8'));
});
