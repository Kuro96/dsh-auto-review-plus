import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { Context } from '@deepseek-ai/cordis';
import AgentRegistry from '@deepseek-ai/dsh-agent';
import LlmRuntime, { LlmAdapter, createMessage } from '@deepseek-ai/dsh-llm';
import SessionStore from '@deepseek-ai/dsh-session';
import SessionProjectionRegistry from '@deepseek-ai/dsh-session-projection';
import SystemPrompt from '@deepseek-ai/dsh-system-prompt';
import ToolRuntime, { defineTool } from '@deepseek-ai/dsh-tools';
import { ToolExecutionPipeline } from '@deepseek-ai/dsh-tools/pipeline';
import * as NativeToolExecutor from '@deepseek-ai/dsh-tool-executor-native';
import ApprovalService, { setApprovalPolicy } from '@deepseek-ai/dsh-user-approval';
import PermissionPresetService from '@deepseek-ai/dsh-permission-presets';
import * as Plus from '../src/index.js';

const allow = () => decision('{"risk":"low","decision":"allow"}');
const unsupported = () => [{ type: 'finish', reason: { kind: 'error', failure: {
  code: 'PI_AI_ERROR', message: '{"detail":"Unsupported parameter: temperature"}',
} } }];
function decision(text) {
  return [
    { type: 'block-start', index: 0, blockType: 'text' },
    { type: 'text-delta', index: 0, text },
    { type: 'block-end', index: 0, block: { type: 'text', text } },
    { type: 'finish', reason: { kind: 'stop' } },
  ];
}

class RecordingAdapter extends LlmAdapter {
  requests = [];
  constructor(scripts) { super(); this.scripts = scripts; }
  async *stream(options) {
    this.requests.push(options);
    const script = this.scripts.shift();
    assert.ok(script, 'review script exhausted');
    yield* typeof script === 'function' ? script(options) : script;
  }
}

async function harness(t, scripts) {
  const ctx = new Context();
  t.after(() => ctx.fiber.dispose());
  const adapter = new RecordingAdapter(scripts);
  let plugin;
  await ctx.effect(async function* () {
    yield ctx.provide('workingDirectory', {
      ensure(agent, signal) { signal?.throwIfAborted(); return Promise.resolve(agent.session.header.cwd ?? '/workspace'); },
    });
    yield (await ctx.plugin(LlmRuntime)).dispose;
    yield (await ctx.plugin(SessionStore)).dispose;
    yield (await ctx.plugin(SessionProjectionRegistry)).dispose;
    yield (await ctx.plugin(AgentRegistry)).dispose;
    yield (await ctx.plugin(SystemPrompt, {})).dispose;
    yield (await ctx.plugin(ToolRuntime)).dispose;
    yield (await ctx.plugin(NativeToolExecutor)).dispose;
    yield ctx.provide('shell', { sandboxMode: 'workspace-write' });
    yield (await ctx.plugin(ApprovalService, { policy: 'never' })).dispose;
    yield (await ctx.plugin(PermissionPresetService, {
      presets: {
        'workspace-write': { sandbox: 'workspace-write', approval: 'ask' },
        'danger-full-access': { sandbox: 'danger-full-access', approval: 'never' },
      },
      defaultPreset: 'workspace-write',
    })).dispose;
    yield ctx.llm.registerAdapter(['review', 'other-review'], adapter);
    plugin = await ctx.plugin(Plus, { defaultForNewSessions: false });
    yield plugin.dispose;
  });
  let runs = 0;
  ctx.tools.register(defineTool({
    name: 'probe', description: 'Count a reviewed tool execution',
    parameters: { path: { type: 'string' } },
    output: { schema: { type: 'string' }, render: (_args, value) => [{ type: 'text', text: value }] },
    async execute() { runs += 1; return 'ran'; },
  }));
  return { ctx, adapter, plugin, runs: () => runs };
}

function calls(ctx, id, count = 3) {
  const session = ctx.sessions.create(id, { meta: { cwd: '/workspace' } });
  ctx.permissionPresets.set(session, 'auto');
  setApprovalPolicy(session, 'never');
  const agent = { id, session, options: { provider: 'review', model: 'same-model' } };
  const schema = [{ name: 'probe', description: 'Count a reviewed tool execution', parameters: {
    type: 'object', properties: { path: { type: 'string' } }, required: ['path'],
  } }];
  const header = (provider = 'review', model = 'same-model') => session.append('request/header', {
    header: { config: { provider, model }, tools: schema }, reason: session.requestHeader() ? 'change' : 'initial',
  });
  header();
  const tools = Array.from({ length: count }, (_, index) => ({
    type: 'tool-call', id: `call-${index}`, name: 'probe', arguments: JSON.stringify({ path: `target-${index}` }),
  }));
  session.append('step/start', { turn: 1, step: 1 });
  session.append('assistant/message', {
    turn: 1, step: 1, stream: [], message: createMessage({
      role: 'assistant', content: tools, source: { kind: 'model', provider: 'review', model: 'same-model' },
    }),
  }, { surfaceOp: 'append' });
  for (const tool of tools) session.append('tool/call', { turn: 1, step: 1, callId: tool.id, name: tool.name, arguments: tool.arguments });
  return {
    session, header,
    async execute(index, signal = new AbortController().signal) {
      const pipeline = new ToolExecutionPipeline(ctx);
      const prepared = await pipeline.prepare({ agent, signal, callId: tools[index].id, name: 'probe', arguments: { path: `target-${index}` } });
      const outcome = prepared.kind === 'dispatch' ? await pipeline.dispatch(prepared.exec) : prepared;
      return pipeline.complete(prepared.exec, outcome);
    },
  };
}

test('keeps the official policy byte-identical while providing a distinct package', () => {
  const original = readFileSync(join(process.env.DSH_TEST_RUNTIME, 'node_modules/@deepseek-ai/dsh-experimental-auto-review/lib/index.js'), 'utf8');
  const adapted = readFileSync(new URL('../src/reviewer.js', import.meta.url), 'utf8');
  const policy = source => /const REVIEW_POLICY = (`[\s\S]*?`);/.exec(source)?.[1];
  assert.ok(policy(original));
  assert.equal(policy(adapted), policy(original));
  assert.equal(Plus.name, 'auto-review-plus');
  assert.equal('default' in Plus, false);
});

test('the real guard retries one action and uses cached omission for the next', async (t) => {
  const { ctx, adapter, runs } = await harness(t, [unsupported(), allow(), allow()]);
  const call = calls(ctx, 'fallback');
  assert.equal((await call.execute(0)).isError, false);
  assert.equal((await call.execute(1)).isError, false);
  assert.equal(runs(), 2);
  assert.equal(adapter.requests.length, 3);
  const { temperature, ...original } = adapter.requests[0];
  assert.equal(temperature, 0);
  assert.deepEqual(adapter.requests[1], original);
  assert.equal(Object.isFrozen(adapter.requests[1]), true);
  assert.equal(Object.hasOwn(adapter.requests[2], 'temperature'), false);
  assert.equal(adapter.requests[2].sessionId, call.session.id);
  assert.equal(adapter.requests[2].purpose, 'auto-review');
});

test('guard cache is isolated by Session, provider and model', async (t) => {
  const { ctx, adapter } = await harness(t, [unsupported(), allow(), allow(), allow(), allow(), allow()]);
  const call = calls(ctx, 'routes', 4);
  await call.execute(0);
  call.header('review', 'other-model');
  await call.execute(1);
  call.header('other-review', 'same-model');
  await call.execute(2);
  call.header();
  await call.execute(3);
  await calls(ctx, 'other-session').execute(0);
  assert.deepEqual(adapter.requests.map(request => request.temperature), [0, undefined, 0, 0, undefined, 0]);
});

test('a denied compatibility retry keeps the final denial and executes no body', async (t) => {
  const { ctx, adapter, runs } = await harness(t, [unsupported(), decision('{"risk":"high","decision":"deny","reason":"sensitive target"}')]);
  const result = await calls(ctx, 'denied').execute(0);
  assert.equal(result.isError, true);
  assert.deepEqual(result.error.info, { name: 'AutoReviewDeniedError', code: 'AUTO_REVIEW_DENIED', reason: 'sensitive target' });
  assert.equal(adapter.requests.length, 2);
  assert.equal(runs(), 0);
});

for (const [label, script, attempts] of [
  ['authentication failure', [{ type: 'finish', reason: { kind: 'error', failure: { code: 'AUTH', message: 'bad credential' } } }], 1],
  ['malformed decision', decision('{"risk":"high","decision":"allow"}'), 1],
  ['failed compatibility retry', null, 2],
]) {
  test(`${label} retains AUTO_REVIEW_FAILED and stops tool execution`, async (t) => {
    const scripts = script ? [script] : [unsupported(), [{ type: 'finish', reason: { kind: 'error', failure: { code: 'SERVER', message: 'retry failed' } } }]];
    const { ctx, adapter, runs } = await harness(t, scripts);
    const result = await calls(ctx, label).execute(0);
    assert.equal(result.isError, true);
    assert.deepEqual(result.error.info, { name: 'AutoReviewFailedError', code: 'AUTO_REVIEW_FAILED' });
    assert.equal(adapter.requests.length, attempts);
    assert.equal(runs(), 0);
  });
}

test('removal drains a compatibility retry and cancels its tool body', async (t) => {
  const entered = Promise.withResolvers();
  const cancelled = Promise.withResolvers();
  const release = Promise.withResolvers();
  const { ctx, adapter, plugin, runs } = await harness(t, [unsupported(), async function* (options) {
    options.signal.addEventListener('abort', () => cancelled.resolve(), { once: true });
    entered.resolve();
    await release.promise;
    yield* allow();
  }]);
  const pending = calls(ctx, 'dispose').execute(0);
  t.after(async () => { release.resolve(); await Promise.allSettled([pending]); });
  await entered.promise;
  const disposing = plugin.dispose();
  await cancelled.promise;
  assert.equal(runs(), 0);
  release.resolve();
  assert.equal((await pending).isError, true);
  await disposing;
  assert.equal(adapter.requests.length, 2);
  assert.equal(runs(), 0);
  assert.equal(ctx.permissionPresets.names.includes('auto'), false);
});
