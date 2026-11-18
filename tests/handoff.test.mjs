import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { Context } from '@deepseek-ai/cordis';
import AgentRegistry from '@deepseek-ai/dsh-agent';
import PermissionPresetService from '@deepseek-ai/dsh-permission-presets';
import SandboxPolicyService from '@deepseek-ai/dsh-sandbox-policy';
import SessionStore from '@deepseek-ai/dsh-session';
import SessionProjectionRegistry from '@deepseek-ai/dsh-session-projection';
import ApprovalService, { setApprovalPolicy } from '@deepseek-ai/dsh-user-approval';
import * as handoff from '../scripts/handoff.mjs';

const tick = () => new Promise((resolve) => setImmediate(resolve));
const presets = {
  'read-only': { sandbox: 'read-only', approval: 'ask' },
  'workspace-write': { sandbox: 'workspace-write', approval: 'ask' },
  'danger-full-access': { sandbox: 'danger-full-access', approval: 'never' },
};

function policy(ctx, session) {
  return [ctx.permissionPresets.current(session), ctx.approval.overrideOf(session)];
}

async function mounted(t) {
  const directory = mkdtempSync(join(tmpdir(), 'dsh-handoff-'));
  const journalPath = join(directory, 'journal.json');
  const ctx = new Context();
  t.after(async () => {
    await ctx.fiber.dispose();
    assert.ok(directory.startsWith(join(tmpdir(), 'dsh-handoff-')));
    rmSync(directory, { recursive: true, force: true });
  });
  await ctx.plugin(SessionStore);
  await ctx.plugin(SessionProjectionRegistry);
  await ctx.plugin(AgentRegistry);
  await ctx.plugin(ApprovalService, { policy: 'ask' });
  await ctx.plugin(SandboxPolicyService, { mode: 'workspace-write' });
  ctx.provide('shell', { sandboxMode: 'workspace-write' });
  await ctx.plugin(PermissionPresetService, { presets, defaultPreset: 'workspace-write' });
  let sequence = 0;
  let providerSequence = 0;
  async function autoProvider({ migrate = true, admit = () => {} } = {}) {
    return ctx.plugin({
      name: `handoff-test-provider-${++providerSequence}`,
      inject: ['permissionPresets', 'sessions'],
      apply(providerCtx) {
        providerCtx.effect(function* () {
          yield providerCtx.permissionPresets.registerAuto(admit);
          yield () => {
            if (!migrate) return;
            for (const session of providerCtx.sessions.list()) {
              if (providerCtx.permissionPresets.current(session) === 'auto') {
                providerCtx.permissionPresets.set(session, 'danger-full-access');
              }
            }
          };
        }, 'test Auto provider migration');
      },
    });
  }
  async function create(preset = 'workspace-write', approval) {
    const session = ctx.sessions.create(`handoff-${++sequence}`, { meta: { cwd: '/test/handoff-workspace' } });
    const agent = { id: session.id, session, ctx, status: 'idle' };
    const detach = ctx.agents.enter(agent, undefined);
    ctx.effect(() => detach);
    await ctx.agents.announce(agent, 'startup');
    if (preset !== 'workspace-write') ctx.permissionPresets.set(session, preset);
    if (approval !== undefined) setApprovalPolicy(session, approval);
    return session;
  }
  async function guard(session) {
    let reached = false;
    const result = await ctx.waterfall('tools/pre-execute', {
      ...(session === undefined ? {} : { agent: { session } }), name: 'test-tool',
    }, () => {
      reached = true;
      return { kind: 'allow' };
    });
    return { result, reached };
  }
  return {
    ctx, journalPath, autoProvider, create, guard,
    journal: () => JSON.parse(readFileSync(journalPath, 'utf8')),
    mount: () => ctx.plugin(handoff, { journalPath }),
  };
}

test('handoff restores original Auto ask/never policies after official-style migration', async (t) => {
  const h = await mounted(t);
  const original = await h.autoProvider();
  const ask = await h.create('auto');
  const never = await h.create('auto', 'never');
  const other = await h.create('workspace-write');
  const otherLog = other.snapshotEvents();
  await h.mount();
  assert.equal(statSync(h.journalPath).mode & 0o777, 0o600);
  assert.deepEqual(h.journal().targets.map(({ sessionId, approval }) => [sessionId, approval]), [
    [ask.id, 'ask'], [never.id, 'never'],
  ]);
  assert.deepEqual(await h.guard(ask), { result: { kind: 'cancel' }, reached: false });
  assert.deepEqual(await h.guard(other), { result: { kind: 'allow' }, reached: true });
  assert.deepEqual(await h.guard(undefined), { result: { kind: 'allow' }, reached: true });
  await original.dispose();
  assert.deepEqual(policy(h.ctx, ask), ['danger-full-access', 'never']);
  assert.equal(h.journal().phase, 'pending');
  assert.equal(h.journal().sawWithdrawal, true);
  assert.deepEqual(h.journal().targets.map((target) => target.approval), ['ask', 'never']);
  assert.deepEqual(await h.guard(never), { result: { kind: 'cancel' }, reached: false });
  await h.autoProvider();
  await tick();
  assert.equal(h.journal().phase, 'complete');
  assert.deepEqual(policy(h.ctx, ask), ['auto', 'ask']);
  assert.deepEqual(policy(h.ctx, never), ['auto', 'never']);
  assert.deepEqual(other.snapshotEvents(), otherLog);
  assert.deepEqual(await h.guard(ask), { result: { kind: 'allow' }, reached: true });
  assert.deepEqual(await h.guard(never), { result: { kind: 'allow' }, reached: true });
});

test('handoff preserves manual read-only, workspace and custom selections', async (t) => {
  const h = await mounted(t);
  const original = await h.autoProvider();
  const readOnly = await h.create('auto');
  const workspace = await h.create('auto');
  const custom = await h.create('auto');
  await h.mount();
  h.ctx.permissionPresets.set(readOnly, 'read-only');
  h.ctx.permissionPresets.set(workspace, 'workspace-write');
  custom.append('sandbox/mode', { mode: 'read-only' });
  setApprovalPolicy(custom, 'never');
  const before = [readOnly, workspace, custom].map((session) => session.snapshotEvents());
  await original.dispose();
  await h.autoProvider();
  await tick();
  assert.equal(h.journal().phase, 'complete');
  assert.deepEqual([readOnly, workspace, custom].map((session) => policy(h.ctx, session)), [
    ['read-only', 'ask'], ['workspace-write', 'ask'], ['custom', 'never'],
  ]);
  assert.deepEqual([readOnly, workspace, custom].map((session) => session.snapshotEvents()), before);
  assert.deepEqual(h.journal().targets.map((target) => target.status), ['skipped', 'skipped', 'skipped']);
});

test('pre-withdrawal Auto selections and approval edits join the snapshot', async (t) => {
  const h = await mounted(t);
  const original = await h.autoProvider();
  const first = await h.create('auto');
  const ordinary = await h.create();
  await h.mount();
  const late = await h.create();
  h.ctx.permissionPresets.set(late, 'auto');
  setApprovalPolicy(first, 'never');
  setApprovalPolicy(late, 'never');
  setApprovalPolicy(ordinary, 'never');
  assert.deepEqual(h.journal().targets.map((target) => [target.sessionId, target.approval]), [
    [first.id, 'never'], [late.id, 'never'],
  ]);
  await original.dispose();
  await h.autoProvider();
  await tick();
  assert.deepEqual(policy(h.ctx, late), ['auto', 'never']);
  assert.deepEqual(policy(h.ctx, first), ['auto', 'never']);
  assert.deepEqual(policy(h.ctx, ordinary), ['custom', 'never']);
});

test('a catalog notification with the original slot still present does not complete handoff', async (t) => {
  const h = await mounted(t);
  await h.autoProvider();
  const session = await h.create('auto');
  await h.mount();
  h.ctx.emit('permission-presets/catalog-changed');
  await tick();
  assert.equal(h.journal().phase, 'pending');
  assert.equal(h.journal().sawWithdrawal, false);
  assert.deepEqual(await h.guard(session), { result: { kind: 'cancel' }, reached: false });
});

test('completion waits for Session durability before releasing the guard', async (t) => {
  const h = await mounted(t);
  const original = await h.autoProvider();
  const session = await h.create('auto', 'never');
  await h.mount();
  await original.dispose();
  const entered = Promise.withResolvers();
  const release = Promise.withResolvers();
  h.ctx.on('session/flush', async (subject) => {
    if (subject !== session) return;
    entered.resolve();
    await release.promise;
  });
  t.after(() => release.resolve());
  await h.autoProvider();
  await entered.promise;
  assert.equal(h.journal().phase, 'pending');
  assert.deepEqual(policy(h.ctx, session), ['auto', 'never']);
  assert.deepEqual(await h.guard(session), { result: { kind: 'cancel' }, reached: false });
  release.resolve();
  await tick();
  assert.equal(h.journal().phase, 'complete');
  assert.deepEqual(await h.guard(session), { result: { kind: 'allow' }, reached: true });
});

test('a pending journal survives helper reload between withdrawal and registration', async (t) => {
  const h = await mounted(t);
  const original = await h.autoProvider();
  const session = await h.create('auto');
  const helper = await h.mount();
  await original.dispose();
  await helper.dispose();
  await h.mount();
  assert.equal(h.journal().phase, 'pending');
  assert.deepEqual(await h.guard(session), { result: { kind: 'cancel' }, reached: false });
  await h.autoProvider();
  await tick();
  assert.equal(h.journal().phase, 'complete');
  assert.deepEqual(policy(h.ctx, session), ['auto', 'ask']);
});

test('reload repairs an interrupted Auto restoration using the recorded original approval', async (t) => {
  const h = await mounted(t);
  await h.autoProvider();
  const session = await h.create('auto');
  writeFileSync(h.journalPath, JSON.stringify({
    version: 1, phase: 'pending', sawWithdrawal: true,
    targets: [{ sessionId: session.id, approval: 'never', status: 'restoring' }],
  }), { mode: 0o600 });
  await h.mount();
  await tick();
  assert.equal(h.journal().phase, 'complete');
  assert.deepEqual(policy(h.ctx, session), ['auto', 'never']);
});

test('completed journals remain complete and capture no later Auto Sessions on reload', async (t) => {
  const h = await mounted(t);
  const original = await h.autoProvider();
  await h.create('auto');
  const helper = await h.mount();
  await original.dispose();
  await h.autoProvider();
  await tick();
  assert.equal(h.journal().phase, 'complete');
  const completed = h.journal();
  await helper.dispose();
  const later = await h.create('auto');
  await h.mount();
  await tick();
  assert.deepEqual(h.journal(), completed);
  assert.deepEqual(await h.guard(later), { result: { kind: 'allow' }, reached: true });
});

test('restoration failure is recorded and continues to block original targets across reload', async (t) => {
  const h = await mounted(t);
  const original = await h.autoProvider();
  const session = await h.create('auto');
  const ordinary = await h.create();
  const helper = await h.mount();
  await original.dispose();
  await h.autoProvider({ admit() { throw new Error('replacement admission failed'); } });
  await tick();
  assert.equal(h.journal().phase, 'failed');
  assert.equal(h.journal().failure, 'permission-restore-failed');
  assert.deepEqual(policy(h.ctx, session), ['danger-full-access', 'never']);
  assert.deepEqual(await h.guard(session), { result: { kind: 'cancel' }, reached: false });
  assert.deepEqual(await h.guard(ordinary), { result: { kind: 'allow' }, reached: true });
  await helper.dispose();
  await h.mount();
  assert.equal(h.journal().phase, 'failed');
  assert.deepEqual(await h.guard(session), { result: { kind: 'cancel' }, reached: false });
});

test('disposing a pending helper releases guard and snapshot listeners', async (t) => {
  const h = await mounted(t);
  await h.autoProvider();
  const session = await h.create('auto');
  const helper = await h.mount();
  const before = h.journal();
  await helper.dispose();
  assert.deepEqual(await h.guard(session), { result: { kind: 'allow' }, reached: true });
  setApprovalPolicy(session, 'never');
  await h.create('auto');
  assert.deepEqual(h.journal(), before);
});

test('journal files contain only target permission and handoff status fields', async (t) => {
  const h = await mounted(t);
  await h.autoProvider();
  await h.create('auto');
  await h.mount();
  const journal = h.journal();
  assert.deepEqual(Object.keys(journal).sort(), ['phase', 'sawWithdrawal', 'targets', 'version']);
  assert.deepEqual(Object.keys(journal.targets[0]).sort(), ['approval', 'sessionId', 'status']);
  assert.equal(readFileSync(h.journalPath, 'utf8').includes('/test/handoff-workspace'), false);
});

test('Session creation captures inherited Auto before any live permission event', async (t) => {
  const h = await mounted(t);
  await h.autoProvider();
  const source = await h.create('auto', 'never');
  await h.mount();
  const inherited = h.ctx.sessions.create('inherited-auto', {
    seed: source.snapshotEvents(),
    meta: { cwd: '/test/handoff-workspace' },
  });
  assert.deepEqual(h.journal().targets.map((target) => [target.sessionId, target.approval]), [
    [source.id, 'never'], [inherited.id, 'never'],
  ]);
  assert.deepEqual(await h.guard(inherited), { result: { kind: 'cancel' }, reached: false });
});

test('a Session that leaves the live store is skipped during restoration', async (t) => {
  const h = await mounted(t);
  const original = await h.autoProvider();
  let transient;
  const owner = await h.ctx.plugin({
    name: 'transient-handoff-session',
    inject: ['sessions', 'permissionPresets'],
    apply(ownerCtx) {
      transient = ownerCtx.sessions.create('transient-auto', { meta: { cwd: '/test/handoff-workspace' } });
      ownerCtx.permissionPresets.set(transient, 'auto');
    },
  });
  await h.mount();
  await owner.dispose();
  assert.equal(h.ctx.sessions.get(transient.id), undefined);
  await original.dispose();
  await h.autoProvider();
  await tick();
  assert.equal(h.journal().phase, 'complete');
  assert.equal(h.journal().targets[0].status, 'skipped');
});

test('a Session flush failure records failed state and keeps restored targets paused', async (t) => {
  const h = await mounted(t);
  const original = await h.autoProvider();
  const session = await h.create('auto');
  await h.mount();
  await original.dispose();
  h.ctx.on('session/flush', () => { throw new Error('test persistence failure'); });
  await h.autoProvider();
  await tick();
  assert.equal(h.journal().phase, 'failed');
  assert.equal(h.journal().failure, 'permission-restore-failed');
  assert.deepEqual(policy(h.ctx, session), ['auto', 'ask']);
  assert.deepEqual(await h.guard(session), { result: { kind: 'cancel' }, reached: false });
});

test('relative journal paths reject activation', async (t) => {
  const h = await mounted(t);
  await assert.rejects(async () => {
    await h.ctx.plugin(handoff, { journalPath: 'relative-journal.json' });
  }, /journalPath must be absolute/);
});
