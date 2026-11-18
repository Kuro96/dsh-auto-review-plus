import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));
const manifest = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));
const archive = join(root, 'build', `${manifest.name}-${manifest.version}.tgz`);

function tar(args) {
  return execFileSync('tar', args, { encoding: 'utf8', maxBuffer: 8_000_000 });
}

test('the distribution contains the isolated client and excludes local plans', () => {
  assert.ok(existsSync(archive), 'Create the distribution with npm pack --pack-destination build.');
  const files = tar(['-tzf', archive]).trim().split('\n');
  assert.equal(files.some(path => path.includes('/.agents/')), false);
  assert.equal(files.some(path => path.includes('/tests/')), false);
  for (const path of ['package/src/client.js', 'package/lib/client.js']) {
    const client = tar(['-xOzf', archive, path]);
    assert.equal(client, readFileSync(join(root, 'src/client.js'), 'utf8'));
    assert.ok(client.includes('auto-review-plus-ui-isolated'));
    assert.equal(client.includes('data-auto-review-plus-settings'), false);
  }
  const archivedManifest = JSON.parse(tar(['-xOzf', archive, 'package/package.json']));
  assert.equal(archivedManifest.version, manifest.version);
  assert.equal(archivedManifest.author, 'Kuro96');
});

test('testing a distribution without fixtures fails with an explanation', (t) => {
  const parent = realpathSync(tmpdir());
  const temporary = realpathSync(mkdtempSync(join(parent, 'dsh-plus-pack-test-')));
  assert.equal(dirname(temporary), parent);
  assert.ok(basename(temporary).startsWith('dsh-plus-pack-test-'));
  t.after(() => rmSync(temporary, { recursive: true, force: true }));
  execFileSync('tar', ['-xzf', archive, '-C', temporary]);
  const check = spawnSync(process.execPath, ['scripts/test-preflight.mjs'], {
    cwd: join(temporary, 'package'), encoding: 'utf8', timeout: 5000,
  });
  assert.equal(check.error, undefined);
  assert.equal(check.status, 1);
  assert.match(check.stderr, /Tests require a source checkout/);
});
