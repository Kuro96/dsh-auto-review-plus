import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import { execFile } from 'node:child_process';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { promisify } from 'node:util';

const exec = promisify(execFile);
const packageRoot = fileURLToPath(new URL('../', import.meta.url));
const runtimeRoot = process.env.DSH_TEST_RUNTIME;
assert.ok(runtimeRoot, 'run with --import ./tests/runtime-hook.mjs or set DSH_TEST_RUNTIME');
const runtime = JSON.parse(await readFile(join(runtimeRoot, 'package.json'), 'utf8'));
assert.equal(runtime.version, '0.2.2-rc.1', 'the loader smoke targets the installed rc.1 runtime');
const manifest = JSON.parse(await readFile(new URL('../package.json', import.meta.url), 'utf8'));
const tarball = join(packageRoot, 'build', `${manifest.name}-${manifest.version}.tgz`);
const fixture = await readFile(new URL('../fixtures/scripted-model.mjs', import.meta.url), 'utf8');
const timeout = 90_000;

async function isolatedProfile(t, layout) {
  const temporaryParent = await realpath(tmpdir());
  const root = await realpath(await mkdtemp(join(temporaryParent, 'dsh-plus-loader-')));
  assert.equal(dirname(root), temporaryParent);
  assert.ok(basename(root).startsWith('dsh-plus-loader-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const home = join(root, 'home');
  const profile = join(home, 'profiles', 'headless');
  const cwd = join(root, 'workspace');
  await Promise.all([mkdir(profile, { recursive: true }), mkdir(cwd, { recursive: true })]);
  const bundles = ['@deepseek-ai/dsh-base', '@deepseek-ai/dsh-headless'];
  if (layout === 'tarball') bundles.push(manifest.name);
  await writeFile(join(profile, 'package.json'), `${JSON.stringify({
    name: 'auto-review-plus-isolated-profile', private: true,
    dependencies: layout === 'linked-file-url' ? { [manifest.name]: `file:${packageRoot}` } : {},
    dsh: { profile: { bundles } },
  }, null, 2)}\n`);
  await writeFile(join(profile, 'pnpm-workspace.yaml'), 'packages:\n  - .\nnodeLinker: hoisted\nautoInstallPeers: false\n');
  await writeFile(join(profile, 'cordis.patch.yml'), '[]\n');
  const env = {
    PATH: process.env.PATH,
    HOME: root,
    TMPDIR: root,
    XDG_CACHE_HOME: join(root, 'cache'),
    XDG_CONFIG_HOME: join(root, 'config'),
    DSH_HOME: home,
    DSH_TELEMETRY_MODE: 'DISABLED',
    DSH_TELEMETRY_DISABLED: '1',
    DEEPSEEK_API_KEY: 'auto-review-plus-fixture-key',
    LANG: 'C.UTF-8',
    NO_COLOR: '1',
    DSH_PLUS_TEST_REPORT: join(root, 'report.json'),
  };
  let pluginEntry;
  if (layout === 'linked-file-url') {
    await mkdir(join(profile, 'node_modules'), { recursive: true });
    await symlink(packageRoot, join(profile, 'node_modules', manifest.name), 'dir');
    pluginEntry = join(packageRoot, 'lib', 'index.js');
  } else {
    const npmConfig = join(root, 'empty-npmrc');
    const npmGlobalConfig = join(root, 'empty-global-npmrc');
    await Promise.all([writeFile(npmConfig, ''), writeFile(npmGlobalConfig, '')]);
    const installed = await exec('npm', [
      'install', '--offline', '--ignore-scripts', '--legacy-peer-deps', '--no-audit', '--no-fund',
      '--package-lock=false', '--cache', join(root, 'npm-cache'),
      '--userconfig', npmConfig, '--globalconfig', npmGlobalConfig, tarball,
    ], { cwd: profile, env, timeout: 30_000, maxBuffer: 2_000_000 });
    t.diagnostic(`isolated local tarball install: ${installed.stdout.trim()}`);
    pluginEntry = join(profile, 'node_modules', manifest.name, 'lib', 'index.js');
    assert.equal(await realpath(pluginEntry), pluginEntry, 'the tarball is installed physically inside the temporary profile');
    assert.equal(existsSync(join(profile, 'node_modules', '@deepseek-ai')), false, 'Host peers come from the DSH runtime');
  }
  assert.ok(existsSync(pluginEntry), 'build the independent plugin before running the loader smoke');
  env.DSH_PLUS_TEST_PLUGIN_URL = pathToFileURL(pluginEntry).href;
  const fixturePath = join(profile, 'scripted-model.mjs');
  await writeFile(fixturePath, fixture);
  const overlays = [
    { id: 'agent-default-model', config: { provider: 'deepseek-official', model: 'plus-loader-fixture' } },
    { id: 'llm-deepseek', config: {
      baseURL: 'http://127.0.0.1:1/anthropic', thinking: 'disabled',
      models: [{ id: 'plus-loader-fixture', contextWindow: 1_000_000, maxTokens: 4096 }],
    } },
    { id: 'llm-deepseek-account', disabled: true },
    { id: 'llm-pi-ai', disabled: true },
    { id: 'session-title-llm', disabled: true },
    { insert: [
      ...layout === 'linked-file-url' ? [{ id: 'auto-review-plus', name: pathToFileURL(pluginEntry).href }] : [],
      { id: 'plus-scripted-model', name: pathToFileURL(fixturePath).href },
    ] },
  ];
  const overlay = join(root, 'test.patch.yml');
  await writeFile(overlay, `${JSON.stringify(overlays, null, 2)}\n`);
  return { root, home, profile, cwd, env, overlay };
}

async function runHeadless(t, layout, permissionMode) {
  const isolated = await isolatedProfile(t, layout);
  const flags = permissionMode === undefined ? [] : ['--permission-mode', permissionMode];
  const args = [
    join(runtimeRoot, 'lib', 'bin.js'), '--profile', 'headless', '--patch', isolated.overlay,
    ...flags, '--approval-policy', 'never', '--json',
    'Execute the three scripted write calls, then finish.',
  ];
  let output;
  try {
    output = await exec(process.execPath, args, {
      cwd: isolated.cwd, env: isolated.env, timeout: 60_000, maxBuffer: 8_000_000,
    });
  } catch (error) {
    assert.fail(`installed DSH headless failed (${error.code ?? error.signal}):\n${error.stdout ?? ''}\n${error.stderr ?? ''}`);
  }
  const events = output.stdout.trim().split('\n').filter(Boolean).map(line => JSON.parse(line));
  const report = JSON.parse(await readFile(isolated.env.DSH_PLUS_TEST_REPORT, 'utf8'));
  assert.equal(events[0].type, 'session');
  assert.deepEqual(events.at(-1).reason, { kind: 'completed' });
  assert.equal(events.at(-1).text, 'Auto review Plus loader fixture completed.');
  assert.equal(report.canonicalLlmInstance, true);
  assert.equal(report.canonicalContextInstance, true);
  const expectedCore = pathToFileURL(join(runtimeRoot, 'node_modules', '@deepseek-ai', 'dsh-llm', 'lib', 'index.js')).href;
  assert.equal(report.coreImportURL, expectedCore);
  assert.equal(report.pluginCoreImportURL, expectedCore);
  assert.equal(report.cordisImportURL, report.pluginCordisImportURL);
  assert.ok(report.cordisImportURL.startsWith(pathToFileURL(join(runtimeRoot, 'node_modules', '@deepseek-ai', 'cordis')).href));
  assert.equal(report.requests.filter(request => request.purpose === null).length, 4);
  assert.deepEqual([...new Set(report.requests.map(request => request.sessionId))], [events[0].sessionId]);
  assert.ok(report.requests.every(request => request.approval === 'never'));
  assert.deepEqual(report.created.map(created => ({ source: created.source, permission: created.permission })), [
    { source: 'startup', permission: 'auto' },
  ]);
  assert.equal(await readFile(join(isolated.cwd, 'allowed-a.txt'), 'utf8'), 'written allowed-a.txt\n');
  assert.equal(await readFile(join(isolated.cwd, 'allowed-b.txt'), 'utf8'), 'written allowed-b.txt\n');
  t.diagnostic(JSON.stringify({
    layout, permissionMode: permissionMode ?? 'plugin default',
    reviewTemperatures: report.requests.filter(request => request.purpose === 'auto-review').map(request => request.hasTemperature ? request.temperature : 'omitted'),
    sessionId: events[0].sessionId,
    purposes: [...new Set(report.requests.map(request => request.purpose))],
    currentPermission: report.requests.at(-1).permission,
    coreImportURL: report.coreImportURL,
    pluginCoreImportURL: report.pluginCoreImportURL,
  }));
  return { ...isolated, report, events };
}

for (const layout of ['linked-file-url', 'tarball']) {
  test(`installed rc.1 Loader applies new-session Auto and temperature recovery (${layout})`, { timeout }, async (t) => {
    if (layout === 'tarball') assert.ok(existsSync(tarball), `Create ${tarball} with npm pack --pack-destination build before running tests.`);
    const { cwd, report, events } = await runHeadless(t, layout);
    const reviews = report.requests.filter(request => request.purpose === 'auto-review');
    assert.deepEqual(reviews.map(request => request.hasTemperature ? request.temperature : 'omitted'), [0, 'omitted', 'omitted', 'omitted']);
    assert.deepEqual(reviews.map(request => request.target), ['allowed-a.txt', 'allowed-a.txt', 'allowed-b.txt', 'denied.txt']);
    assert.deepEqual(reviews.map(request => request.decision), ['unsupported', 'allow', 'allow', 'deny']);
    assert.equal(reviews[0].messages, reviews[1].messages, 'the retry preserves the frozen review snapshot');
    assert.ok(report.requests.every(request => request.permission === 'auto'));
    assert.equal(existsSync(join(cwd, 'denied.txt')), false);
    const results = events.filter(event => event.type === 'tool_result');
    assert.deepEqual(results.map(result => result.status), ['completed', 'completed', 'error']);
    assert.equal(results[2].error.code, 'AUTO_REVIEW_DENIED');
    assert.equal(report.results[2].error.code, 'AUTO_REVIEW_DENIED');
    assert.equal(report.results[2].isError, true);
    assert.ok(results[2].result.includes('body was not executed'));
  });
}

test('the installed headless runner applies an explicit permission flag after the plugin default', { timeout }, async (t) => {
  const { cwd, report, events } = await runHeadless(t, 'linked-file-url', 'workspace-write');
  assert.equal(report.requests.filter(request => request.purpose === 'auto-review').length, 0);
  assert.ok(report.requests.every(request => request.permission === 'custom'), 'workspace-write plus the explicit never approval policy is a custom preset');
  assert.equal(await readFile(join(cwd, 'denied.txt'), 'utf8'), 'written denied.txt\n');
  assert.deepEqual(events.filter(event => event.type === 'tool_result').map(result => result.status), ['completed', 'completed', 'completed']);
  assert.equal(report.permissions.filter(event => event.type === 'permission/preset').at(-1).data.preset, 'workspace-write');
});
