import assert from 'node:assert/strict';
import test from 'node:test';
import { Context } from '@deepseek-ai/cordis';
import AgentRegistry from '@deepseek-ai/dsh-agent';
import PermissionPresetService from '@deepseek-ai/dsh-permission-presets';
import SandboxPolicyService from '@deepseek-ai/dsh-sandbox-policy';
import SessionStore, { Session } from '@deepseek-ai/dsh-session';
import SessionProjectionRegistry from '@deepseek-ai/dsh-session-projection';
import ApprovalService from '@deepseek-ai/dsh-user-approval';
import { installNewSessionDefault } from '../src/defaults.js';

const presets = {
  'read-only': { sandbox: 'read-only', approval: 'ask' },
  'workspace-write': { sandbox: 'workspace-write', approval: 'ask' },
  'danger-full-access': { sandbox: 'danger-full-access', approval: 'never' },
};

function permissionEvents(session) {
  return session.snapshotEvents()
    .filter((event) => ['permission/preset', 'sandbox/mode', 'approval/policy'].includes(event.type))
    .map((event) => [event.type, event.data]);
}

function policyOf(ctx, session) {
  return {
    preset: ctx.permissionPresets.current(session),
    sandbox: ctx.sandboxPolicy.overrideOf(session),
    approval: ctx.approval.overrideOf(session),
  };
}

function permissionSeed(preset = 'danger-full-access', approval = 'never') {
  const source = Session.create('seed-source');
  source.append('permission/preset', { preset });
  source.append('sandbox/mode', { mode: 'danger-full-access' });
  source.append('approval/policy', { policy: approval });
  return source.snapshotEvents();
}

async function mounted(t, options = {}) {
  const ctx = new Context();
  t.after(() => ctx.fiber.dispose());
  await ctx.plugin(SessionStore);
  await ctx.plugin(SessionProjectionRegistry);
  await ctx.plugin(AgentRegistry);
  await ctx.plugin(ApprovalService, { policy: 'ask' });
  await ctx.plugin(SandboxPolicyService, { mode: 'workspace-write' });
  ctx.provide('shell', { sandboxMode: 'workspace-write' });
  await ctx.plugin(PermissionPresetService, { presets, defaultPreset: 'workspace-write' });
  let admissions = 0;
  await ctx.plugin({
    name: 'test-auto-admission',
    inject: ['permissionPresets'],
    apply(autoCtx) {
      autoCtx.permissionPresets.registerAuto(() => {
        admissions += 1;
        options.admit?.();
      });
    },
  });

  let enabled = options.enabled ?? true;
  let sequence = 0;
  let defaultsFiber;
  async function installDefaults() {
    assert.equal(defaultsFiber, undefined);
    defaultsFiber = await ctx.plugin({
      name: 'test-default-for-new-sessions',
      inject: ['permissionPresets'],
      apply(defaultCtx) {
        installNewSessionDefault(defaultCtx, () => enabled);
      },
    });
  }
  async function uninstallDefaults() {
    await defaultsFiber.dispose();
    defaultsFiber = undefined;
  }
  function newSession({ seed, meta = {}, inheritedEventCount } = {}) {
    return ctx.sessions.create(`defaults-${++sequence}`, {
      meta: { cwd: '/test/defaults-workspace', ...meta },
      ...(seed === undefined ? {} : { seed }),
      ...(inheritedEventCount === undefined ? {} : { inheritedEventCount }),
    });
  }
  async function announce(session, { source = 'startup', setup } = {}) {
    // AgentRegistry drives the real lifecycle; this carrier owns no agent loop.
    const agent = { id: session.id, session, ctx, status: 'idle' };
    await setup?.(session, agent);
    const detach = ctx.agents.enter(agent, undefined);
    ctx.effect(() => detach);
    try {
      await ctx.agents.announce(agent, source);
    } catch (error) {
      detach();
      throw error;
    }
    return { agent, session };
  }
  async function create(options = {}) {
    return announce(newSession(options), options);
  }
  if (options.install !== false) await installDefaults();
  return {
    ctx,
    create,
    newSession,
    announce,
    installDefaults,
    uninstallDefaults,
    setEnabled(value) { enabled = value; },
    admissions() { return admissions; },
  };
}

test('new roots follow the live on/off/on preference without changing prior Sessions', async (t) => {
  const h = await mounted(t);
  const created = [];
  for (const enabled of [true, false, true]) {
    h.setEnabled(enabled);
    const { session } = await h.create();
    created.push(session);
    assert.deepEqual(policyOf(h.ctx, session), enabled
      ? { preset: 'auto', sandbox: 'danger-full-access', approval: 'ask' }
      : { preset: 'workspace-write', sandbox: 'workspace-write', approval: 'ask' });
  }
  assert.deepEqual(created.map((session) => h.ctx.permissionPresets.current(session)), [
    'auto', 'workspace-write', 'auto',
  ]);
  assert.deepEqual(h.ctx.permissionPresets.catalog().defaultOptions.map((option) => option.value), [
    'read-only', 'workspace-write', 'danger-full-access',
  ]);
  assert.equal(h.ctx.permissionPresets.defaultPreset, 'workspace-write');
});

test('the default listener runs before core pinning and leaves a complete Auto projection', async (t) => {
  const h = await mounted(t, { install: false });
  const observed = [];
  h.ctx.on('agent/created', ({ agent }) => {
    observed.push(policyOf(h.ctx, agent.session));
  });
  await h.installDefaults();
  const { session } = await h.create();
  assert.deepEqual(permissionEvents(session), [
    ['permission/preset', { preset: 'auto' }],
    ['sandbox/mode', { mode: 'danger-full-access' }],
    ['approval/policy', { policy: 'ask' }],
  ]);
  assert.deepEqual(observed, [{ preset: 'auto', sandbox: 'danger-full-access', approval: 'ask' }]);
  assert.deepEqual(h.ctx.sessionProjections.snapshot(session, ['permissions']).values.permissions, {
    currentValue: 'auto',
  });
  assert.equal(h.admissions(), 2, 'selection and core restore admission both run');
});

test('installing the policy preserves existing live and pre-announced blank Sessions', async (t) => {
  const h = await mounted(t, { install: false });
  const { session: live } = await h.create();
  h.ctx.permissionPresets.set(live, 'danger-full-access');
  const liveEvents = permissionEvents(live);
  const blank = h.newSession();
  assert.equal(blank.seq, 0);
  await h.installDefaults();
  await h.announce(blank);
  assert.deepEqual(permissionEvents(live), liveEvents);
  assert.equal(h.ctx.permissionPresets.current(live), 'danger-full-access');
  assert.equal(h.ctx.permissionPresets.current(blank), 'workspace-write');
  const { session: fresh } = await h.create();
  assert.equal(h.ctx.permissionPresets.current(fresh), 'auto');
});

for (const source of ['resume', 'clear', 'compact']) {
  test(`${source} uses the recorded permission rather than the new-session preference`, async (t) => {
    const h = await mounted(t);
    const { session } = await h.create({ source, seed: permissionSeed() });
    assert.deepEqual(policyOf(h.ctx, session), {
      preset: 'danger-full-access', sandbox: 'danger-full-access', approval: 'never',
    });
    assert.equal(h.admissions(), 0);
  });
}

test('a fresh-looking resume lifecycle also keeps the core default', async (t) => {
  const h = await mounted(t);
  const { session } = await h.create({ source: 'resume' });
  assert.deepEqual(policyOf(h.ctx, session), {
    preset: 'workspace-write', sandbox: 'workspace-write', approval: 'ask',
  });
  assert.equal(h.admissions(), 0);
});

for (const scenario of [
  { name: 'empty seed with an unseeded header', options: { seed: [] }, expected: 'workspace-write' },
  { name: 'nonempty seed with an unseeded header', options: { seed: permissionSeed() }, expected: 'danger-full-access' },
  { name: 'empty inherited seed', options: { seed: [], meta: { isSeeded: true }, inheritedEventCount: 0 }, expected: 'workspace-write' },
  { name: 'nonempty inherited seed', options: { seed: permissionSeed(), meta: { isSeeded: true }, inheritedEventCount: 3 }, expected: 'danger-full-access' },
]) {
  test(`startup preserves ${scenario.name}`, async (t) => {
    const h = await mounted(t);
    const { session } = await h.create(scenario.options);
    assert.equal(h.ctx.permissionPresets.current(session), scenario.expected);
    assert.equal(h.admissions(), 0);
    assert.equal(permissionEvents(session).some(([type, data]) => type === 'permission/preset' && data.preset === 'auto'), false);
  });
}

for (const [name, meta] of [
  ['parent lineage', { parentSession: 'parent-session' }],
  ['delegation depth', { delegationDepth: 1 }],
  ['subagent origin', { origin: 'subagent' }],
]) {
  test(`startup excludes a child identified by ${name}`, async (t) => {
    const h = await mounted(t);
    const { session } = await h.create({ meta });
    assert.deepEqual(policyOf(h.ctx, session), {
      preset: 'workspace-write', sandbox: 'workspace-write', approval: 'ask',
    });
    assert.equal(h.admissions(), 0);
  });
}

test('a delegated Auto child retains its never approval pin', async (t) => {
  const h = await mounted(t);
  const { session } = await h.create({
    meta: { parentSession: 'parent-session', delegationDepth: 1, origin: 'subagent' },
    setup(child) {
      child.append('sandbox/mode', { mode: 'danger-full-access', source: 'delegation' });
      child.append('approval/policy', { policy: 'never', source: 'delegation' });
      child.append('permission/preset', { preset: 'auto' });
    },
  });
  assert.deepEqual(policyOf(h.ctx, session), {
    preset: 'auto', sandbox: 'danger-full-access', approval: 'never',
  });
  assert.equal(h.admissions(), 1, 'core validates the inherited Auto identity');
});

for (const scenario of [
  {
    name: 'explicit preset identity',
    setup(session) { session.append('permission/preset', { preset: 'workspace-write' }); },
    expected: { preset: 'workspace-write', sandbox: 'workspace-write', approval: 'ask' },
  },
  {
    name: 'explicit sandbox mode',
    setup(session) { session.append('sandbox/mode', { mode: 'read-only' }); },
    expected: { preset: 'read-only', sandbox: 'read-only', approval: 'ask' },
  },
  {
    name: 'explicit approval policy',
    setup(session) { session.append('approval/policy', { policy: 'never' }); },
    expected: { preset: 'custom', sandbox: 'workspace-write', approval: 'never' },
  },
  {
    name: 'explicit mode equal to the core default',
    setup(session) { session.append('sandbox/mode', { mode: 'workspace-write' }); },
    expected: { preset: 'workspace-write', sandbox: 'workspace-write', approval: 'ask' },
  },
  {
    name: 'a seed marker appended during setup',
    setup(session) { session.append('session/end-seed', {}); },
    expected: { preset: 'workspace-write', sandbox: 'workspace-write', approval: 'ask' },
  },
]) {
  test(`startup preserves ${scenario.name}`, async (t) => {
    const h = await mounted(t);
    const { session } = await h.create({ setup: scenario.setup });
    assert.deepEqual(policyOf(h.ctx, session), scenario.expected);
    assert.equal(h.admissions(), 0);
  });
}

test('a complete preset selected during setup takes precedence', async (t) => {
  const h = await mounted(t);
  const { session } = await h.create({
    setup(value) { h.ctx.permissionPresets.set(value, 'danger-full-access'); },
  });
  assert.deepEqual(policyOf(h.ctx, session), {
    preset: 'danger-full-access', sandbox: 'danger-full-access', approval: 'never',
  });
  assert.equal(h.admissions(), 0);
});

test('unrelated setup events retain eligibility for the Auto default', async (t) => {
  const h = await mounted(t);
  const { session } = await h.create({
    setup(value) { value.append('model/selection', { provider: 'test-provider', model: 'test-model' }); },
  });
  assert.deepEqual(policyOf(h.ctx, session), {
    preset: 'auto', sandbox: 'danger-full-access', approval: 'ask',
  });
});

test('manual permission changes remain selected through preference changes and later creations', async (t) => {
  const h = await mounted(t);
  const { session } = await h.create();
  h.ctx.permissionPresets.set(session, 'read-only');
  const recorded = permissionEvents(session);
  h.setEnabled(false);
  await h.create();
  h.setEnabled(true);
  await h.create();
  assert.deepEqual(permissionEvents(session), recorded);
  assert.deepEqual(policyOf(h.ctx, session), {
    preset: 'read-only', sandbox: 'read-only', approval: 'ask',
  });
});

test('disposing and reinstalling the policy releases its listeners and preserves existing permissions', async (t) => {
  const h = await mounted(t);
  const { session: previous } = await h.create();
  const recorded = permissionEvents(previous);
  await h.uninstallDefaults();
  const { session: whileDisposed } = await h.create();
  assert.equal(h.ctx.permissionPresets.current(whileDisposed), 'workspace-write');
  await h.installDefaults();
  const { session: afterReload } = await h.create();
  assert.equal(h.ctx.permissionPresets.current(afterReload), 'auto');
  assert.deepEqual(permissionEvents(previous), recorded);
  assert.equal(h.ctx.permissionPresets.current(whileDisposed), 'workspace-write');
});

test('Auto admission errors reject creation before a default permission event is appended', async (t) => {
  const h = await mounted(t, { admit() { throw new Error('review integration is closing'); } });
  const session = h.newSession();
  await assert.rejects(h.announce(session), /review integration is closing/);
  assert.deepEqual(permissionEvents(session), []);
});
